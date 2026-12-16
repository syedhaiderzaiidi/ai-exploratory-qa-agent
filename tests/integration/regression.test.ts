import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import type { Page } from '@playwright/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { UsageLedger } from '../../src/agent/budget.ts';
import { AnthropicProvider } from '../../src/agent/providers/anthropic.ts';
import { RegressionConfigSchema } from '../../src/agent/regression/config.ts';
import { AnthropicCaseProvider, CaseActionSchema, type CaseAction, type CaseContext, type CaseProvider } from '../../src/agent/regression/provider.ts';
import { runRegression, type RegressionReport } from '../../src/agent/regression/runner.ts';
import { RegressionStore } from '../../src/agent/regression/store.ts';
import { parseSuite } from '../../src/agent/regression/suite.ts';
import { writeReports } from '../../src/agent/regression/write.ts';
import { APP_LOGIN, startRecordsApp } from '../support/records-app.ts';

let app: Awaited<ReturnType<typeof startRecordsApp>>;
let data: string;

beforeAll(async () => {
  app = await startRecordsApp();
  data = mkdtempSync(path.join(os.tmpdir(), 'qa-regression-'));
});
afterAll(async () => {
  await app.close();
  rmSync(data, { recursive: true, force: true });
});
beforeEach(() => {
  app.state.writes.length = 0;
  app.state.rateLimited = false;
  app.state.expireOnce = false;
});

const suiteOf = (...ids: string[]) =>
  parseSuite(`# Mock suite\n\nUse the mock account only.\n\n${ids.map((id) => `## ${id} — Case ${id}\nCategory: Functional\nPreconditions: Signed in\nSteps: Do ${id}.\nExpected result: Works.\n`).join('\n')}`);

type Step = (ref: (name: string) => string) => Partial<CaseAction> & Pick<CaseAction, 'type'>;

/** Stands in for the model: a fixed list of actions per case, with element refs looked up in what it is shown. */
class ScriptedProvider implements CaseProvider {
  readonly model = 'scripted';
  readonly live = false;
  readonly seen: CaseContext[] = [];
  private index = new Map<string, number>();
  private readonly scripts: Record<string, Step[]>;
  constructor(scripts: Record<string, Step[]>) {
    this.scripts = scripts;
  }

  async next(ctx: CaseContext) {
    this.seen.push(ctx);
    const id = ctx.testCase.id;
    // A case that restarts (empty history) begins its script again.
    const i = ctx.history.length === 0 ? 0 : (this.index.get(id) ?? 0);
    this.index.set(id, i + 1);
    const elements = (JSON.parse(ctx.observation) as { elements?: Array<{ ref: string; name: string }> }).elements ?? [];
    const ref = (name: string) => elements.find((e) => e.name === name)?.ref ?? 'e999';
    const step = this.scripts[id]?.[i] ?? (() => ({ type: 'conclude' as const, coverage: 'blocked' as const }));
    return { value: CaseActionSchema.parse(step(ref)), usage: { inputTokens: 100, outputTokens: 10, reservedUsd: 0, actualUsd: 0 } };
  }
}

const rowsShown: Step = () => ({ type: 'assert', assertion: 'rows_count', op: 'gte', count: 1 });
const full: Step = () => ({ type: 'conclude', coverage: 'full', actual: 'seen' });

async function run(
  ids: string[],
  provider: CaseProvider | undefined,
  overrides: Record<string, unknown> = {},
): Promise<{ report: RegressionReport; store: RegressionStore; asked: string[] }> {
  const config = RegressionConfigSchema.parse({ targetUrl: `${app.url}/records`, budgetUsd: 1, ignoreRequests: ['/api/telemetry'], ...overrides });
  const store = new RegressionStore(data, `run-${Math.random().toString(36).slice(2)}`);
  const asked: string[] = [];
  const signIn = async (page: Page) => {
    await page.fill('input[type=email]', APP_LOGIN.email);
    await page.fill('input[type=password]', APP_LOGIN.password);
    await page.click('button');
    await page.waitForURL('**/records');
  };
  const report = await runRegression({
    executionId: path.basename(store.dir),
    suite: suiteOf(...ids),
    config,
    provider,
    authorizedTargets: [app.url],
    store,
    headless: true,
    ask: async (message, page) => {
      asked.push(message);
      if (/Sign in/.test(message)) {
        // The application may already be redirecting there on its own.
        if (!page.url().includes('/login')) await page.goto(`${app.url}/login`).catch(() => {});
        await page.waitForURL('**/login');
        await signIn(page);
        return '';
      }
      return message.startsWith('Type START') ? 'START' : '';
    },
  });
  writeReports(store, report);
  return { report, store, asked };
}

const statuses = (r: RegressionReport) => Object.fromEntries(r.results.map((c) => [c.id, c.status]));

describe('guided regression against the mock application', () => {
  it('keeps the manual sign-in, judges with local checks, and sends no secrets or writes', async () => {
    const provider = new ScriptedProvider({
      'TC-001': [rowsShown, full],
      'TC-002': [
        (ref) => ({ type: 'fill', ref: ref('Search records'), value: '  Orch  ' }),
        () => ({ type: 'assert', assertion: 'every_row_matches_any', column: 'Name', values: ['Orch'] }),
        full,
      ],
      'TC-003': [
        (ref) => ({ type: 'click', ref: ref('Industries') }),
        (ref) => ({ type: 'click', ref: ref('Robotics') }),
        () => ({ type: 'assert', assertion: 'every_row_matches_any', column: 'Industry', values: ['Robotics'] }),
        full,
      ],
      'TC-004': [(ref) => ({ type: 'click', ref: ref('Add to Pipeline') }), () => ({ type: 'conclude', coverage: 'blocked' })],
      'TC-005': [rowsShown, () => ({ type: 'conclude', coverage: 'partial', actual: 'subjective' })],
      'TC-006': [(ref) => ({ type: 'click', ref: ref('Send intro') }), () => ({ type: 'conclude', coverage: 'full' })],
    });
    const { report, store, asked } = await run(['TC-001', 'TC-002', 'TC-003', 'TC-004', 'TC-005', 'TC-006'], provider);

    expect(statuses(report)).toEqual({ 'TC-001': 'Pass', 'TC-002': 'Pass', 'TC-003': 'Fail', 'TC-004': 'Blocked', 'TC-005': 'Inconclusive', 'TC-006': 'Blocked' });
    expect(report.status).toBe('completed');
    expect(report.results.every((r) => r.executed && r.screenshots.length >= 1)).toBe(true);
    expect(app.state.writes).toEqual([]);
    // One sign-in served every case.
    expect(asked.filter((m) => /Sign in/.test(m))).toHaveLength(1);

    const sent = JSON.stringify(provider.seen);
    expect(sent).not.toContain(APP_LOGIN.password);
    expect(sent).not.toContain(APP_LOGIN.email);
    expect(sent).not.toContain('ada@example.test');
    expect(sent).not.toContain('12,000,000');

    const results = JSON.parse(readFileSync(path.join(store.dir, 'results.json'), 'utf8'));
    expect(results.metrics).toMatchObject({ total: 6, executed: 6, executionCoveragePct: 100 });
    expect(results.results[2]).toMatchObject({ id: 'TC-003', preconditions: 'Signed in', steps: 'Do TC-003.', expected: 'Works.' });
    expect(readdirSync(path.join(store.dir, 'defects'))).toEqual(['DEF-001.md']);
    expect(readFileSync(path.join(store.dir, 'report.html'), 'utf8')).toContain('data:image/png;base64,');
    for (const file of ['report.md', 'summary.md', 'log.jsonl']) expect(readFileSync(path.join(store.dir, file), 'utf8').length).toBeGreaterThan(50);
  });

  it('allows a listed write only during its own case, and only with read-only off', async () => {
    const add: Step[] = [(ref) => ({ type: 'click', ref: ref('Add to Pipeline') }), () => ({ type: 'assert', assertion: 'text_visible', text: 'Added' }), full];
    const rules = {
      readOnly: false,
      allowActions: [{ case: 'TC-001', name: 'Add to Pipeline' }],
      allowWrites: [{ case: 'TC-001', method: 'POST', url: '/api/pipeline' }],
    };
    const { report } = await run(['TC-001', 'TC-002'], new ScriptedProvider({ 'TC-001': add, 'TC-002': add }), rules);
    expect(statuses(report)).toEqual({ 'TC-001': 'Pass', 'TC-002': 'Blocked' });
    expect(app.state.writes).toEqual(['/api/pipeline']);
  });

  it('stops everything on HTTP 429', async () => {
    const provider = new ScriptedProvider({
      'TC-001': [
        () => {
          app.state.rateLimited = true;
          return { type: 'assert', assertion: 'rows_count', op: 'gte', count: 1 };
        },
        full,
      ],
    });
    const { report } = await run(['TC-001', 'TC-002', 'TC-003'], provider);
    expect(report.status).toBe('stopped');
    expect(report.stopReason).toContain('429');
    expect(report.results.map((r) => [r.status, r.executed])).toEqual([
      ['Pass', true],
      ['Blocked', false],
      ['Blocked', false],
    ]);
  });

  it('pauses for a manual sign-in when the session expires, then restarts the case', async () => {
    let expired = false;
    const provider = new ScriptedProvider({
      'TC-001': [
        () => {
          if (!expired) app.state.expireOnce = expired = true;
          return { type: 'navigate', url: '/records' };
        },
        rowsShown,
        full,
      ],
    });
    const { report, asked } = await run(['TC-001'], provider);
    expect(report.reauthentications).toBe(1);
    expect(asked.some((m) => m.includes('session expired during TC-001'))).toBe(true);
    expect(statuses(report)).toEqual({ 'TC-001': 'Pass' });
  });

  it('preflight signs in and reports what the guard blocks without calling a model', async () => {
    const { report } = await run(['TC-001'], undefined, { ignoreRequests: [] });
    expect(report.status).toBe('preflight');
    expect(report.results).toEqual([]);
    expect(report.blockedRequests.map((b) => b.url)).toEqual([`${app.url}/api/telemetry`]);
  });

  it('charges the Claude provider to the ledger and stops at the execution budget', async () => {
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const client = {
      messages: {
        create: async (body: Anthropic.MessageCreateParamsNonStreaming) => {
          requests.push(body);
          const input = { ...CaseActionSchema.parse({ type: 'conclude', coverage: 'partial' }) };
          return { content: [{ type: 'tool_use', id: 't', name: 'case_action', input }], stop_reason: 'tool_use', usage: { input_tokens: 3000, output_tokens: 200 } } as unknown as Anthropic.Message;
        },
      },
    };
    const ledger = new UsageLedger(path.join(data, 'ledger.json'), { aggregateCapUsd: 50, verifiedFundsUsd: 50 });
    // Enough for one call's worst-case reservation, not for a second.
    const provider = new AnthropicCaseProvider(new AnthropicProvider({ client, ledger, model: 'claude-sonnet-5-5', runId: 'budget', runBudgetUsd: 0.032, maxOutputTokens: 2000 }));
    const { report } = await run(['TC-001', 'TC-002', 'TC-003'], provider);
    expect(requests).toHaveLength(1);
    expect(report.status).toBe('stopped');
    expect(report.stopReason).toContain('Budget limit');
    expect(report.results.map((r) => r.status)).toEqual(['Inconclusive', 'Blocked', 'Blocked']);
    expect(ledger.entries()).toHaveLength(1);
    expect(report.results[0]!.costUsd).toBeCloseTo(0.008, 6);
    const tool = requests[0]!.tools![0] as unknown as { input_schema: { required: string[]; properties: Record<string, object> } };
    expect(JSON.stringify(tool)).not.toContain('anyOf');
    expect(tool.input_schema.required).toEqual(Object.keys(tool.input_schema.properties));
  });
});
