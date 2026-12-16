import { describe, expect, it } from 'vitest';
import { briefFor, InvestigationProvider, investigateQueue, type InvestigateInput, type ReinvestigationRequest } from '../../src/agent/hybrid/investigate.ts';
import { reconcile } from '../../src/agent/hybrid/reconcile.ts';
import { ZERO_USAGE } from '../../src/agent/providers/types.ts';
import type { TestResult } from '../../src/shared/hybrid.ts';
import type { RunReport } from '../../src/shared/schemas.ts';
import { finishAction, ScriptedProvider } from '../support/fixtures.ts';
import { criteria, limits, requirements, result } from '../support/hybrid.ts';

/** The discrepancy queue with mocked AI runs: limits, spend, cancellation and escalation. */

const TOTAL = 'REQ-CART-02#cart.total';
const ADD = 'REQ-CART-01#cart.add';
const REMOVE = 'REQ-CART-01#cart.remove';
const bad = { path: 'cart' as const, failure: 'wrong-value' as const, actual: 'Total is $1 short' };

/** A mocked reinvestigation run that ends with one total check, or none. */
function fakeRun(verdict: 'pass' | 'fail' | 'none', cost = 0, extra: Partial<RunReport> = {}): RunReport {
  const id = `${Math.random().toString(16).slice(2, 10)}-mock-run`;
  const step = { index: 0, action: { type: 'check', checkType: 'total_equals_sum', requirementId: 'REQ-CART-02', params: {}, rationale: 'r' }, outcome: 'ok', urlBefore: 'http://127.0.0.1:4310/cart', timestamp: '2026-10-01T10:00:00.000Z' };
  return {
    id,
    account: { alias: 'buyer', role: 'Shopper' },
    config: { targetUrl: 'http://127.0.0.1:4310/', credentialsProvided: true },
    provider: { label: 'Mock', live: true },
    steps: verdict === 'none' ? [] : [step],
    checks: verdict === 'none' ? [] : [{ stepIndex: 0, checkType: 'total_equals_sum', requirementId: 'REQ-CART-02', status: verdict, expected: 'Total is the sum', actual: verdict, url: 'http://127.0.0.1:4310/cart' }],
    findings: [],
    summary: {},
    usage: { actualCostUsd: cost, calls: 1, inputTokens: 1, outputTokens: 1 },
    ...extra,
  } as unknown as RunReport;
}

function setup(ai: TestResult[], det: TestResult[], overrides: Partial<InvestigateInput> = {}) {
  const asked: ReinvestigationRequest[] = [];
  const input: InvestigateInput = {
    queue: reconcile(criteria, ai, det, { maxEvidenceAgeDays: 30 }),
    criteria,
    requirements,
    ai,
    deterministic: det,
    limits: limits(),
    reinvestigate: async (r) => (asked.push(r), fakeRun('fail')),
    paid: false,
    remainingUsd: () => 0,
    signal: new AbortController().signal,
    deadline: Date.now() + 60_000,
    ...overrides,
  };
  return { input, asked };
}

const disputed = (): [TestResult[], TestResult[]] => [[result('ai', TOTAL, 'pass', { path: 'cart' })], [result('deterministic', TOTAL, 'fail', bad)]];
const three = (): [TestResult[], TestResult[]] => [[], [result('deterministic', TOTAL, 'fail', bad), result('deterministic', ADD, 'fail'), result('deterministic', REMOVE, 'fail')]];

describe('targeted investigation', () => {
  it('confirms a deterministic failure the mocked AI reproduces', async () => {
    const { input, asked } = setup(...disputed());
    const { investigations, assisted } = await investigateQueue(input);
    expect(investigations).toMatchObject([{ resolution: 'confirmed', status: 'resolved', aiAttempts: 1 }]);
    expect(assisted[0]).toMatchObject({ source: 'assisted', outcome: 'fail' });
    expect(asked[0]!.requirement).toBe('REQ-CART-02: The cart total equals the sum of all line subtotals.');
  });

  it('keeps a repeatable deterministic failure when the AI cannot reproduce it', async () => {
    const { input } = setup(...disputed(), { reinvestigate: async () => fakeRun('pass') });
    expect((await investigateQueue(input)).investigations[0]).toMatchObject({ resolution: 'unresolved', status: 'unresolved', reason: expect.stringContaining('stands') });
  });

  it('calls an AI failure a false positive only when nobody sees it again', async () => {
    const [ai, det] = [[result('ai', TOTAL, 'fail', bad)], [result('deterministic', TOTAL, 'pass', { path: 'cart' })]];
    expect((await investigateQueue(setup(ai, det, { reinvestigate: async () => fakeRun('pass') }).input)).investigations[0]!.resolution).toBe('false-positive');
    expect((await investigateQueue(setup(ai, det).input)).investigations[0]!.resolution).toBe('unresolved');
  });

  it('calls a flaky check intermittent before spending anything', async () => {
    const [ai, det] = disputed();
    const { input, asked } = setup(ai, det, { rerun: async () => [result('deterministic', TOTAL, 'pass', { path: 'cart' })] });
    expect((await investigateQueue(input)).investigations[0]!.resolution).toBe('intermittent');
    expect(asked).toEqual([]);
  });

  it('stops after the attempt limit when no attempt reaches a verdict', async () => {
    let calls = 0;
    const { input } = setup(...disputed(), { reinvestigate: async () => ((calls += 1), fakeRun('none')), limits: limits({ maxAttemptsPerDiscrepancy: 3 }) });
    expect((await investigateQueue(input)).investigations[0]).toMatchObject({ status: 'unresolved', aiAttempts: 3 });
    expect(calls).toBe(3);
  });

  it('stops at the action limit and hands each attempt only what is left', async () => {
    const offered: number[] = [];
    const step = fakeRun('pass').steps[0]!;
    const { input } = setup(...disputed(), {
      limits: limits({ maxActionsPerDiscrepancy: 5, maxAttemptsPerDiscrepancy: 5 }),
      reinvestigate: async (r) => (offered.push(r.maxActions), fakeRun('none', 0, { steps: [step, step, step] })),
    });
    const [investigation] = (await investigateQueue(input)).investigations;
    expect(offered).toEqual([5, 2]);
    expect(investigation!.reason).toContain('actions');
  });

  it('looks at each discrepancy once, up to the investigation limit', async () => {
    const [ai, det] = three();
    const { input, asked } = setup(ai, det, { limits: limits({ maxInvestigations: 2, maxAttemptsPerDiscrepancy: 1 }) });
    input.queue = [...input.queue, ...input.queue];
    const { investigations } = await investigateQueue(input);
    expect(investigations).toHaveLength(3);
    expect(investigations[2]).toMatchObject({ status: 'skipped', reason: expect.stringContaining('limit of 2') });
    expect(asked.length).toBe(2);
  });

  it('never spends more than the authorized budget, and finishes the queue', async () => {
    let spent = 0;
    const budgets: number[] = [];
    const [ai, det] = three();
    const { input } = setup(ai, det, {
      paid: true,
      limits: limits({ maxUsdPerInvestigation: 0.3, maxAttemptsPerDiscrepancy: 1 }),
      remainingUsd: () => 0.5 - spent,
      reinvestigate: async (r) => {
        budgets.push(r.budgetUsd);
        spent += r.budgetUsd;
        return fakeRun('fail', r.budgetUsd);
      },
    });
    const { investigations, stopped } = await investigateQueue(input);
    expect(budgets[0]).toBeCloseTo(0.3);
    expect(budgets[1]).toBeCloseTo(0.2);
    expect(spent).toBeLessThanOrEqual(0.5 + 1e-9);
    expect(investigations.map((i) => i.status)).toEqual(['unresolved', 'unresolved', 'skipped']);
    expect(stopped).toContain('budget');
  });

  it('stops on cancellation or the time limit without asking again', async () => {
    const cancel = new AbortController();
    const [ai, det] = three();
    const cancelled = setup(ai, det, { signal: cancel.signal, reinvestigate: async () => (cancel.abort(), fakeRun('none')) });
    const out = await investigateQueue(cancelled.input);
    expect(out.investigations.map((i) => i.reason)).toEqual([expect.stringContaining('Cancelled'), expect.stringContaining('Cancelled'), expect.stringContaining('Cancelled')]);

    let clock = 0;
    const late = setup(ai, det, { deadline: 10, now: () => (clock += 20) });
    expect((await investigateQueue(late.input)).investigations.every((i) => i.status === 'skipped' && i.reason.includes('time limit'))).toBe(true);
    expect(late.asked).toEqual([]);
  });

  it('survives a failing provider and carries on with the next discrepancy', async () => {
    let calls = 0;
    const [ai, det] = three();
    const { input } = setup(ai, det, {
      reinvestigate: async () => {
        if ((calls += 1) === 1) throw new Error('provider unavailable');
        return fakeRun('none');
      },
    });
    const { investigations } = await investigateQueue(input);
    expect(investigations).toHaveLength(3);
    expect(investigations[0]!.reason).toContain('provider unavailable');
    expect(investigations.every((i) => i.status !== 'resolved')).toBe(true);
  });

  it('flags everything and returns at once when no AI is approved', async () => {
    const [ai, det] = three();
    const { input } = setup(ai, det, { reinvestigate: undefined });
    const { investigations, assisted } = await investigateQueue(input);
    expect(investigations.map((i) => [i.resolution, i.status, i.costUsd])).toEqual(Array(3).fill(['unresolved', 'skipped', 0]));
    expect(assisted).toEqual([]);
  });

  it('sends only the one discrepancy to the AI', async () => {
    const [ai, det] = three();
    const all = setup(ai, det).input;
    const comparison = all.queue.find((c) => c.criterionId === TOTAL)!;
    const brief = briefFor(comparison, criteria.find((c) => c.id === TOTAL), requirements[1]!.text, [], det.slice(0, 1));
    expect(brief.length).toBeLessThan(4000);
    expect(brief).toContain('Total is $1 short');
    expect(brief).toContain('buyer');
    expect(brief).not.toContain('cart.remove');
  });

  it('plans for free and attaches screenshots to the first request only', async () => {
    const base = new ScriptedProvider([finishAction, finishAction]);
    const provider = new InvestigationProvider(base, 'REQ-CART-02', [{ caption: 'c', data: 'x' }]);
    expect((await provider.plan({} as never)).usage).toEqual(ZERO_USAGE);
    await provider.decide({} as never, new AbortController().signal);
    await provider.decide({} as never, new AbortController().signal);
    expect(base.seen.map((c) => c.images?.length ?? 0)).toEqual([1, 0]);
  });
});
