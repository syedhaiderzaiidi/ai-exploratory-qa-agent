import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { UsageLedger } from '../../src/agent/budget.ts';
import { buildDefects, buildMetrics } from '../../src/agent/hybrid/registry.ts';
import { hybridToHtml, hybridToMarkdown } from '../../src/agent/hybrid/report.ts';
import { HybridStore } from '../../src/agent/hybrid/store.ts';
import { InvariantEngine } from '../../src/agent/oracles/invariants.ts';
import type { PageState } from '../../src/agent/oracles/state.ts';
import { TargetPolicy, reviewAction } from '../../src/agent/policy.ts';
import { AnthropicProvider, type MessagesClient } from '../../src/agent/providers/anthropic.ts';
import { BudgetExceededError, ProviderTimeoutError, ProviderUnavailableError, type DecisionContext } from '../../src/agent/providers/types.ts';
import { REDACTED, Redactor } from '../../src/agent/redact.ts';
import { RegressionGuard } from '../../src/agent/regression/guard.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import { RunStore } from '../../src/agent/store.ts';
import { benchmarkMetrics } from '../../src/quality/benchmark.ts';
import { evaluateGates } from '../../src/quality/gates.ts';
import { recordsFromHybrid } from '../../src/quality/records.ts';
import { safeCell } from '../../src/reports/csv.ts';
import { reproductionScript } from '../../src/reports/script.ts';
import { demoRequirements, el, observation, tempDir } from '../support/fixtures.ts';
import { defect, hybrid, result, run } from '../support/quality-fixtures.ts';

const scope = { pathPrefixes: [], allowFormSubmission: true, checkResponsive: true };

const baseState = (over: Partial<PageState> = {}): PageState => ({
  url: 'http://127.0.0.1:4310/cart',
  title: 'Cart',
  headings: ['Cart'],
  blocks: [],
  fields: [],
  dialogs: [],
  busy: [],
  counters: [],
  quantities: [],
  disabledButtons: [],
  forms: 1,
  unreadableQuantities: 0,
  ...over,
});

describe('Phase 2 hybrid verification attribution', () => {
  it('treats deterministic verification results under the hybrid execution id as independent even when only AI is in sources', () => {
    const h = hybrid(
      [defect({ discovery: 'both', resultIds: ['ai1', 'det1'] })],
      { deterministic: [result({ id: 'det1', executionId: '44444444-4444-4444-8444-444444444444', reproduced: true })] },
      {
        sources: [{ role: 'ai', executionId: '22222222-2222-4222-8222-222222222222', label: 'Live exploration', live: true, independent: true }],
      },
    );
    const [rec] = recordsFromHybrid(h);
    expect(rec).toMatchObject({ verification: 'independently-verified', state: 'reproduced-verified' });
  });
});

describe('UsageLedger fail-closed protection', () => {
  it('refuses to reset spend when the ledger file contains corrupt JSON or an unknown version', () => {
    const badJson = path.join(tempDir(), 'corrupt-ledger.json');
    writeFileSync(badJson, '{not valid json', 'utf8');
    expect(() => new UsageLedger(badJson, { aggregateCapUsd: 10, verifiedFundsUsd: 10 })).toThrow(BudgetExceededError);

    const badVersion = path.join(tempDir(), 'bad-version.json');
    writeFileSync(badVersion, JSON.stringify({ version: 99, entries: [] }), 'utf8');
    expect(() => new UsageLedger(badVersion, { aggregateCapUsd: 10, verifiedFundsUsd: 10 })).toThrow(BudgetExceededError);
  });
});

describe('Policy and regression guard hardening', () => {
  it('enforces path-prefix boundaries and blocks data:/blob: document navigations', () => {
    const p = new TargetPolicy({ targetUrl: 'http://127.0.0.1:4310/catalog', scope: { ...scope, pathPrefixes: ['/catalog'] } }, ['http://127.0.0.1:4310']);
    expect(p.isNavigationAllowed('/catalog')).toBe(true);
    expect(p.isNavigationAllowed('/catalog/item-1')).toBe(true);
    expect(p.isNavigationAllowed('/catalog-admin')).toBe(false);
    expect(p.isNavigationAllowed('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(p.isDocumentRequestAllowed('data:text/html,hi')).toBe(false);
    expect(p.isDocumentRequestAllowed('blob:http://127.0.0.1:4310/abc')).toBe(false);
  });

  it('refuses Enter key submission when form submission is disabled and destructive keyboard activation', () => {
    const noSubmit = new TargetPolicy({ targetUrl: 'http://127.0.0.1:4310/', scope: { ...scope, allowFormSubmission: false } }, ['http://127.0.0.1:4310']);
    expect(reviewAction({ type: 'press', key: 'Enter', rationale: '' }, undefined, noSubmit, true).allowed).toBe(false);
    expect(reviewAction({ type: 'press', key: 'Tab', rationale: '' }, undefined, noSubmit, true).allowed).toBe(true);
    const del = el('e1', 'button', 'Delete account');
    expect(reviewAction({ type: 'press', key: 'Enter', rationale: '' }, del, noSubmit, false).allowed).toBe(false);
  });

  it('refuses long destructive labels and GraphQL mutations over GET in RegressionGuard', () => {
    const guard = new RegressionGuard({
      targetUrl: 'http://127.0.0.1:4310',
      readOnly: true,
      allowRequests: [],
      allowWrites: [],
      allowActions: [],
      ignoreRequests: [],
      cases: [],
      maxStepsPerCase: 10,
      maxBudgetUsd: 0,
      model: 'claude-opus-5-5',
      browser: 'chromium',
      headless: true,
      attendedSignIn: false,
      allowedResourceOrigins: [],
      pauseAfterSignInMs: 0,
      captureScreenshots: false,
      redactPatterns: [],
    } as never);
    const longDelete = el('e1', 'button', 'Delete this customer account permanently now');
    expect(guard.reviewControl(longDelete)).toMatch(/never pressed/);
    expect(guard.review({ method: 'GET', url: 'http://127.0.0.1:4310/graphql?query=mutation%20%7B%20deleteUser%20%7D', body: null })).toMatch(/GraphQL mutation/);
  });
});

describe('Persistence durability', () => {
  it('handles concurrent saves without temp-file collision and skips corrupt JSONL review lines', async () => {
    const dir = tempDir();
    const runs = new RunStore(dir);
    const r = run();
    await Promise.all([runs.save(r), runs.save(r), runs.save(r)]);
    expect((await runs.load(r.id))?.id).toBe(r.id);

    const reviewFile = path.join(runs.runDir(r.id), 'reviews.jsonl');
    writeFileSync(reviewFile, `${JSON.stringify({ id: 'F-001', action: 'approve', at: '2026-12-01T00:00:00Z' })}\n{corrupt line\n${JSON.stringify({ id: 'F-002', action: 'reject', at: '2026-12-02T00:00:00Z' })}\n`, 'utf8');
    expect(await runs.reviews(r.id)).toHaveLength(2);

    const hybrids = new HybridStore(dir);
    const h = hybrid();
    await Promise.all([hybrids.save(h), hybrids.save(h)]);
    mkdirSync(hybrids.dir(h.id), { recursive: true });
    writeFileSync(path.join(hybrids.dir(h.id), 'reviews.jsonl'), `${JSON.stringify({ target: 'defect', id: 'D-1', action: 'approve', at: '2026-12-01T00:00:00Z' })}\ntruncated\n`, 'utf8');
    expect(await hybrids.reviews(h.id)).toHaveLength(1);
  });
});

describe('Redactor and CSV formula protection', () => {
  it('masks encoded secrets, Basic auth, cookies, JWTs and GitHub fine-grained tokens', () => {
    const r = new Redactor(['my pass/123']);
    expect(r.text(`url=${encodeURIComponent('my pass/123')}`)).toBe(`url=${REDACTED}`);
    expect(r.text(`b64=${Buffer.from('my pass/123').toString('base64')}`)).toBe(`b64=${REDACTED}`);
    expect(r.text('Authorization: Basic dXNlcjpwYXNzMTIzNDU2')).toBe(`Authorization: ${REDACTED}`);
    expect(r.text('Cookie: session=abc123; theme=dark')).toBe(`Cookie: ${REDACTED}`);
    expect(r.text('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456')).toBe(REDACTED);
    expect(r.text(`github_pat_${'1234567890'.repeat(3)}`)).toBe(REDACTED);
  });

  it('neutralizes spreadsheet formulas even with leading whitespace or newlines', () => {
    expect(safeCell(' =SUM(A1:A2)')).toBe("' =SUM(A1:A2)");
    expect(safeCell('\n=1+1')).toBe("'\n=1+1");
    expect(safeCell('normal text')).toBe('normal text');
  });
});

describe('Anthropic provider conservative error settlement', () => {
  const decisionCtx = (): DecisionContext => ({
    requirements: parseRequirements(demoRequirements()),
    targetOrigin: 'http://127.0.0.1:4310',
    credentialsAvailable: false,
    maxSteps: 5,
    checkResponsive: false,
    plan: { items: [{ id: 'S01', title: 't', requirementIds: ['REQ-AUTH-01'], technique: 'positive', risk: 'high', rationale: 'r' }] },
    observation: observation(),
    history: [],
    checks: [],
    stepIndex: 0,
    stepsRemaining: 5,
  });

  it('keeps reservation counted on 5xx errors and settles to 0 on 4xx rejections', async () => {
    const l500 = new UsageLedger(path.join(tempDir(), 'l500.json'), { aggregateCapUsd: 10, verifiedFundsUsd: 10 });
    const c500: MessagesClient = {
      messages: {
        create: async () => {
          throw new Anthropic.InternalServerError(500, { type: 'error', error: { type: 'api_error', message: 'boom' } }, 'boom', new Headers());
        },
      },
    };
    await expect(new AnthropicProvider({ client: c500, ledger: l500, runId: 'r1', runBudgetUsd: 1 }).decide(decisionCtx(), new AbortController().signal)).rejects.toBeInstanceOf(ProviderTimeoutError);
    expect(l500.entries()[0]!.status).toBe('unknown-charged');
    expect(l500.committedUsd()).toBeGreaterThan(0);

    const l401 = new UsageLedger(path.join(tempDir(), 'l401.json'), { aggregateCapUsd: 10, verifiedFundsUsd: 10 });
    const c401: MessagesClient = {
      messages: {
        create: async () => {
          throw new Anthropic.AuthenticationError(401, { type: 'error', error: { type: 'authentication_error', message: 'bad' } }, 'bad', new Headers());
        },
      },
    };
    await expect(new AnthropicProvider({ client: c401, ledger: l401, runId: 'r2', runBudgetUsd: 1 }).decide(decisionCtx(), new AbortController().signal)).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(l401.entries()[0]!.status).toBe('settled');
    expect(l401.committedUsd()).toBe(0);
  });
});

describe('Trust gates, reporting integrity, invariants and repro scripts', () => {
  it('marks weighted-precision inconclusive when judged findings lack severity instead of not-applicable', () => {
    const m = benchmarkMetrics({ truth: [], findings: [{ id: 'F-1', severity: undefined, verdict: 'false-positive' }] });
    const v = evaluateGates({ benchmark: m, runComplete: true, accepted: [] });
    const wp = v.gates.find((g) => g.id === 'weighted-precision')!;
    expect(wp.result).toBe('inconclusive');
    expect(wp.detail).toMatch(/1 false positive/);
  });

  it('places REPORT INCOMPLETE at the top of Markdown and HTML reports and counts defect statuses accurately', () => {
    const h = hybrid([
      defect({ id: 'D-1', status: 'confirmed' }),
      defect({ id: 'D-2', status: 'intermittent' }),
      defect({ id: 'D-3', status: 'suspected' }),
      defect({ id: 'D-4', kind: 'accessibility', status: 'confirmed' }),
    ]);
    const metrics = buildMetrics({ defects: h.defects, comparisons: [], investigations: [], independentlyVerified: 0, criteria: 1, phases: [] });
    expect(metrics.confirmedDefects).toBe(1);
    expect(metrics.suspectedDefects).toBe(1);

    h.notices = ['REPORT INCOMPLETE. Missing F-9'];
    expect(hybridToMarkdown(h).startsWith('> **REPORT INCOMPLETE.')).toBe(true);
    expect(hybridToHtml(h)).toContain('<body><div class="incomplete" role="alert">REPORT INCOMPLETE.');
  });

  it('prevents transitive single-linkage chaining in groupNotes', () => {
    const defects = buildDefects({
      criteria: [],
      results: { ai: [], deterministic: [], assisted: [] },
      comparisons: [],
      investigations: [],
      suspicions: [
        { executionId: 'e1', requirementId: 'REQ-1', text: 'First Name field fails validation on checkout form submission', steps: [], evidence: [] },
        { executionId: 'e1', requirementId: 'REQ-1', text: 'First Name and Last Name values disappear after reload', steps: [], evidence: [] },
        { executionId: 'e1', requirementId: 'REQ-1', text: 'Last Name label overlaps price badge on phone width', steps: [], evidence: [] },
      ],
    });
    expect(defects).toHaveLength(2);
  });

  it('does not misattribute an already-stuck spinner or blame a disabled button', () => {
    const engine = new InvariantEngine({ loadingLimitMs: 8000 });
    const before = baseState({ busy: ['span.spinner'], disabledButtons: ['Submit'] });
    const after = baseState({ busy: ['span.spinner'], disabledButtons: ['Submit'] });
    const found = engine.afterAction({ kind: 'click', target: { name: 'Submit', role: 'button' } }, before, after, 9000);
    expect(found.some((s) => s.signature.startsWith('loading-stuck'))).toBe(false);
    expect(found.some((s) => s.signature.startsWith('no-feedback'))).toBe(false);
  });

  it('includes adapterById in generated reproduction scripts when adapterId is present', () => {
    const [rec] = recordsFromHybrid(hybrid([defect()], undefined, { adapterId: 'saucedemo' }));
    const script = reproductionScript(rec!);
    expect(script.script).toContain("import { adapterById } from '../../src/agent/adapters/index.ts';");
    expect(script.script).toContain('adapter: adapterById("saucedemo")');
  });
});
