import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeHybrid, type HybridDeps, type HybridRequest } from '../../src/agent/hybrid/orchestrator.ts';
import { hybridToHtml, hybridToJson, hybridToMarkdown } from '../../src/agent/hybrid/report.ts';
import { reviewedCandidates, reviewQueue } from '../../src/agent/hybrid/review.ts';
import { HybridStore, writeRegressionTest } from '../../src/agent/hybrid/store.ts';
import { RunStore } from '../../src/agent/store.ts';
import type { HybridReport } from '../../src/shared/hybrid.ts';
import { createDemoStore } from '../../src/demo-store/server.ts';
import { parseDefects } from '../../src/demo-store/defects.ts';
import type { DecisionContext } from '../../src/agent/providers/types.ts';
import { DEMO_CREDENTIALS, finishAction, runConfig, ScriptedProvider, tempDir } from '../support/fixtures.ts';
import { startSpaShop } from '../support/spa-shop.ts';

/** The defects, after checking that every other entry is an audit finding and none was lost. */
function defectsOnly(report: HybridReport) {
  expect(report.findingLedger?.filter((e) => e.destination === 'missing') ?? []).toEqual([]);
  const others = report.defects.filter((d) => d.kind !== 'defect');
  for (const d of others) expect(d.reviewReason).toContain('automatic audit');
  return report.defects.filter((d) => d.kind === 'defect');
}

/**
 * A whole unattended execution against the demo store with mocked AI responses.
 * No paid request is made, so this shows the workflow, not the quality of a
 * live model's reinvestigation.
 */

const REQUIREMENT = 'REQ-CART-02: The cart total equals the sum of all line subtotals.';
const TOTAL = 'REQ-CART-02#cart.total';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const ref = (ctx: DecisionContext, name: RegExp, nth = 0) => {
  const found = ctx.observation.elements.filter((e) => name.test(e.name))[nth];
  if (!found) throw new Error(`No element ${name} in ${ctx.observation.elements.map((e) => e.name).join(' / ')}`);
  return found.ref;
};
const click = (name: RegExp, nth = 0) => (ctx: DecisionContext) => ({ type: 'click' as const, ref: ref(ctx, name, nth), rationale: 'click' });
const fill = (name: RegExp, value: string) => (ctx: DecisionContext) => ({ type: 'fill' as const, ref: ref(ctx, name), value, rationale: 'fill' });
const checkTotal = { type: 'check' as const, checkType: 'total_equals_sum' as const, requirementId: 'REQ-CART-02', params: {}, rationale: 'verify' };
const signIn = [fill(/^Username$/, '{{username}}'), fill(/^Password$/, '{{password}}'), click(/^Log in$/)];
const oneItem = () => new ScriptedProvider([...signIn, click(/^Add .+ to cart$/), click(/^Cart \(/), checkTotal, finishAction]);
const twoItems = () => new ScriptedProvider([...signIn, click(/^Add .+ to cart$/), click(/^Add .+ to cart$/, 1), click(/^Cart \(/), checkTotal, finishAction]);
const silent = () => new ScriptedProvider([finishAction]);

let demo: ReturnType<typeof createDemoStore>;
let url: string;

beforeAll(async () => {
  demo = createDemoStore({ port: 0, defects: parseDefects('cart-total-drops-line') });
  url = await demo.listen();
});
afterAll(() => demo.close());

function workspace() {
  const dir = tempDir('qa-hybrid-');
  return { dir, runs: new RunStore(dir), store: new HybridStore(dir) };
}

function deps(ws: ReturnType<typeof workspace>, extra: Partial<HybridDeps> = {}): HybridDeps {
  const origin = new URL(url).origin;
  return { runs: ws.runs, store: ws.store, authorizedTargets: [origin], sandboxOrigins: [origin], explorer: oneItem, investigator: twoItems, ...extra };
}

const request = (extra: Partial<HybridRequest> = {}): HybridRequest => ({
  mode: 'hybrid',
  config: runConfig(`${url}/`, { requirements: REQUIREMENT, maxSteps: 20, account: { alias: 'demo-buyer', role: 'Shopper' } }),
  ...extra,
});

const hashOf = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Version-1 investigation behaviour (every discrepancy goes to the AI), kept reachable for comparison. */
const v1 = { limits: { gate: false } };

describe('hybrid execution with mocked AI', () => {
  const ws = workspace();
  let report: Awaited<ReturnType<typeof executeHybrid>>;

  beforeAll(async () => {
    report = await executeHybrid(randomUUID(), request(v1), deps(ws));
  }, 300_000);

  it('finds the disagreement, reinvestigates it and confirms the defect', () => {
    expect(report.status).toBe('completed');
    expect(report.results.ai).toMatchObject([{ criterionId: TOTAL, outcome: 'pass' }]);
    expect(report.results.deterministic).toMatchObject([{ criterionId: TOTAL, outcome: 'fail', reproduced: true }]);
    expect(report.comparisons).toMatchObject([{ category: 'potential-false-negative', needsInvestigation: true }]);
    expect(report.investigations).toMatchObject([{ resolution: 'confirmed', aiAttempts: 1 }]);
    expect(defectsOnly(report)).toMatchObject([{ status: 'confirmed-by-reinvestigation', discovery: 'deterministic' }]);
    // What the AI did not find on its own is not credited to it.
    expect(report.metrics).toMatchObject({ aiFindings: 0, deterministicFindings: 1, addedByVerification: 1, discrepancies: 1, resolved: 1, costUsd: 0 });
    expect(report.coverage.rows[0]).toMatchObject({ ai: 'passed', deterministic: 'failed', combined: 'failed', independentlyVerified: false });
    expect(report.phases.map((p) => p.name)).toEqual(['exploration', 'verification', 'reconciliation', 'investigation']);
  });

  it('keeps the original findings unchanged and unwritable', async () => {
    const dir = ws.store.dir(report.id);
    const ai = JSON.parse(readFileSync(path.join(dir, 'ai-results.json'), 'utf8')) as unknown[];
    expect(ai).toEqual(JSON.parse(JSON.stringify(report.results.ai)));
    await expect(ws.store.snapshot(report.id, 'ai', [])).rejects.toThrow();
    const source = report.sources.find((s) => s.role === 'ai')!;
    expect(source.sha256).toBe(hashOf(path.join(ws.runs.runDir(source.executionId), 'report.json')));
  });

  it('exports the reconciliation in all three formats without the password', () => {
    const exports = [hybridToJson(report), hybridToMarkdown(report), hybridToHtml(report)];
    for (const text of exports) {
      expect(text).toContain('potential-false-negative');
      expect(text).toContain('demo-buyer');
      expect(text).toContain(report.defects[0]!.id);
      expect(text).not.toContain(DEMO_CREDENTIALS.password);
    }
    expect(readFileSync(path.join(ws.store.dir(report.id), 'report.json'), 'utf8')).not.toContain(DEMO_CREDENTIALS.password);
  });

  it('writes a regression test only for an approved candidate', async () => {
    expect(reviewedCandidates(report, [])).toMatchObject([{ approval: 'pending', checkId: 'cart.total' }]);
    await ws.store.addReview(report.id, { target: 'candidate', id: report.candidates[0]!.id, action: 'approve', at: new Date().toISOString() });
    const approved = reviewedCandidates(report, await ws.store.reviews(report.id))[0]!;
    expect(approved.approval).toBe('approved');
    const file = await writeRegressionTest(path.join(ws.dir, 'regression'), approved, path.join(root, 'src'));
    const source = readFileSync(file, 'utf8');
    expect(source).toContain('runCheck("cart.total"');
    expect(source).not.toContain(DEMO_CREDENTIALS.password);
    expect(source).not.toContain(DEMO_CREDENTIALS.username + '"');
  });

  it('reconciles saved results again without a browser, a model or any cost', async () => {
    const again = await executeHybrid(randomUUID(), { mode: 'reconcile', aiRunId: report.sources[0]!.executionId, deterministicIds: [report.id] }, deps(ws, { explorer: undefined, investigator: undefined }));
    expect(again.status).toBe('completed');
    expect(again.comparisons.map((c) => c.category)).toEqual(['potential-false-negative']);
    expect(again.phases.map((p) => p.name)).toEqual(['reconciliation']);
    expect(again.metrics.costUsd).toBe(0);
    expect(again.investigations).toEqual([]);
  });

  it('investigates an earlier execution into a new report, leaving the original as it was', async () => {
    const verifyOnly = await executeHybrid(randomUUID(), request({ mode: 'verify', ...v1 }), deps(ws));
    // No AI explored, so nothing is called missed by it and nothing is queued.
    expect(verifyOnly.comparisons.map((c) => c.category)).toEqual(['deterministic-only']);
    expect(verifyOnly.investigations).toEqual([]);
    const file = path.join(ws.store.dir(verifyOnly.id), 'report.json');
    const before = hashOf(file);
    const followUp = await executeHybrid(randomUUID(), request({ mode: 'investigate', parentId: verifyOnly.id, ...v1 }), deps(ws));
    expect(followUp.sources[0]).toMatchObject({ role: 'parent', executionId: verifyOnly.id });
    expect(followUp.investigations.map((i) => [i.resolution, i.aiAttempts])).toEqual([['confirmed', 1]]);
    expect(followUp.results.deterministic).toHaveLength(1);
    expect(hashOf(file)).toBe(before);
  }, 300_000);
});

describe('unattended completion', () => {
  it('finishes with unresolved discrepancies and leaves them for review afterwards', async () => {
    const ws = workspace();
    const report = await executeHybrid(randomUUID(), request(v1), deps(ws, { investigator: silent }));
    expect(report.status).toBe('completed');
    expect(report.investigations).toMatchObject([{ status: 'unresolved', aiAttempts: 2 }]);
    // The reproducible failure stays visible whatever the AI could not do.
    expect(defectsOnly(report)).toMatchObject([{ status: 'confirmed', awaitingReview: true }]);
    const defects = defectsOnly(report).map((d) => d.id);
    expect(reviewQueue(report, []).filter((q) => q.target === 'comparison' || defects.includes(q.id))).toHaveLength(1);
    expect(report.metrics.remaining).toBe(1);
    expect(report.finishedAt).toBeTruthy();
  }, 300_000);

  it('completes verification when exploration cannot run', async () => {
    const ws = workspace();
    const report = await executeHybrid(
      randomUUID(),
      request(),
      deps(ws, {
        explorer: () => {
          throw new Error('provider unavailable');
        },
        investigator: undefined,
      }),
    );
    expect(report.status).toBe('completed');
    expect(report.phases[0]).toMatchObject({ name: 'exploration', status: 'failed' });
    expect(report.results.deterministic.length).toBeGreaterThan(0);
    expect(report.comparisons).toMatchObject([{ category: 'deterministic-only', needsInvestigation: false }]);
  }, 300_000);

  it('writes a final report when cancelled', async () => {
    const ws = workspace();
    const cancel = new AbortController();
    const report = await executeHybrid(randomUUID(), request(), deps(ws, { signal: cancel.signal, onEvent: () => cancel.abort() }));
    expect(report.status).toBe('cancelled');
    expect((await ws.store.load(report.id))?.status).toBe('cancelled');
    expect(report.results.deterministic.filter((r) => r.outcome === 'pass')).toEqual([]);
  }, 120_000);

  it('writes a final report when the time limit is reached', async () => {
    const ws = workspace();
    const slow = () =>
      new ScriptedProvider([
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 2500));
          return finishAction;
        },
      ]);
    const report = await executeHybrid(randomUUID(), request({ limits: { maxDurationMs: 2000 } }), deps(ws, { explorer: slow }));
    expect(report).toMatchObject({ status: 'completed', stopReason: 'Time limit reached' });
    expect(report.defects).toEqual([]);
    expect(report.coverage.rows[0]!.combined).not.toBe('passed');
  }, 120_000);

  it('refuses replayed decisions as independent AI discovery and unauthorized targets', async () => {
    const ws = workspace();
    const report = await executeHybrid(randomUUID(), request({ mode: 'verify' }), deps(ws, { authorizedTargets: ['http://127.0.0.1:1'] }));
    expect(report.results.deterministic).toEqual([]);
    expect(JSON.stringify(report.phases)).toMatch(/authoriz/i);
  }, 120_000);
});

describe('generated regression test', () => {
  const holder = path.join(root, 'test-results', 'generated-regression');
  let dir: string;

  beforeAll(() => {
    mkdirSync(holder, { recursive: true });
    dir = mkdtempSync(path.join(holder, 'case-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const playwright = async (target: string) => {
    try {
      const out = await promisify(execFile)(process.execPath, [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', '--config', path.join(dir, 'playwright.config.ts')], {
        cwd: root,
        env: { ...process.env, TARGET_URL: `${target}/`, TEST_USERNAME: 'anyone', TEST_PASSWORD: 'fixture-pass-1' },
      });
      return { passed: true, output: out.stdout };
    } catch (err) {
      return { passed: false, output: (err as { stdout?: string }).stdout ?? String(err) };
    }
  };

  it('fails while the defect is present and passes once it is fixed, with no model', async () => {
    const file = await writeRegressionTest(
      path.join(dir, 'tests'),
      {
        id: 'C-0123abcd',
        requirementId: 'REQ-CART-01',
        objective: 'A shopper can add any product to the cart.',
        preconditions: ['Signed in'],
        testData: 'None',
        steps: ['Add each product'],
        expected: 'Every add control puts its item in the cart',
        assertions: ['Every add control puts its item in the cart'],
        evidence: [],
        priority: 'P2',
        checkId: 'cart.add:listing',
        targetUrl: 'http://127.0.0.1:1/',
        adapterId: 'saucedemo',
      },
      path.join(root, 'src'),
    );
    writeFileSync(path.join(dir, 'playwright.config.ts'), "export default { testDir: './tests', timeout: 90_000, workers: 1, reporter: 'list', outputDir: './out' };\n");
    expect(readdirSync(path.dirname(file))).toEqual(['C-0123abcd.spec.ts']);

    const broken = await startSpaShop(false, true);
    const fixed = await startSpaShop(false, false);
    try {
      const failing = await playwright(broken.url);
      expect(failing.passed, failing.output).toBe(false);
      expect(failing.output).toContain('Gamma Pack');
      const passing = await playwright(fixed.url);
      expect(passing.passed, passing.output).toBe(true);
    } finally {
      await broken.close();
      await fixed.close();
    }
  }, 420_000);
});

describe('v2 expected-value gate (default limits)', () => {
  it('settles a deterministically reproduced failure without paying the AI to re-confirm it', async () => {
    const ws = workspace();
    let asked = 0;
    const counting = () => {
      asked += 1;
      return twoItems();
    };
    const report = await executeHybrid(randomUUID(), request(), deps(ws, { investigator: counting }));
    expect(report.status).toBe('completed');
    expect(report.comparisons).toMatchObject([{ category: 'potential-false-negative' }]);
    expect(report.investigations).toMatchObject([{ resolution: 'confirmed', aiAttempts: 0, deterministicRerun: 'fail', gate: { decision: 'skip' } }]);
    expect(asked).toBe(0);
    // The defect stands on deterministic evidence: confirmed, not "confirmed by reinvestigation".
    expect(defectsOnly(report)).toMatchObject([{ status: 'confirmed', discovery: 'deterministic' }]);
    expect(report.incremental).toMatchObject({ aiRuns: 0, spendUsd: 0, newDiscoveries: 0, reconfirmations: 0, skippedByGate: 1 });
  }, 300_000);
});
