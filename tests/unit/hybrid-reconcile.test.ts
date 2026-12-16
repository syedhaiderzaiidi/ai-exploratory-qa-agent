import { describe, expect, it } from 'vitest';
import { controlItem, deriveCriteria, pageKind } from '../../src/agent/hybrid/criteria.ts';
import { assess, coverage, reconcile, sameFailure } from '../../src/agent/hybrid/reconcile.ts';
import { accuracy, buildCandidates, buildDefects, buildMetrics } from '../../src/agent/hybrid/registry.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import type { Category, TestResult } from '../../src/shared/hybrid.ts';
import { demoRequirements } from '../support/fixtures.ts';
import { criteria, requirements, result } from '../support/hybrid.ts';

const ADD = 'REQ-CART-01#cart.add';
const REMOVE = 'REQ-CART-01#cart.remove';
const TOTAL = 'REQ-CART-02#cart.total';
const OPTS = { maxEvidenceAgeDays: 30 };
const compare = (ai: TestResult[], det: TestResult[]) => reconcile(criteria, ai, det, OPTS);
const ai = (o: TestResult['outcome'], extra: Partial<TestResult> = {}, id = ADD) => result('ai', id, o, extra);
const det = (o: TestResult['outcome'], extra: Partial<TestResult> = {}, id = ADD) => result('deterministic', id, o, extra);

const defectsFor = (aiResults: TestResult[], detResults: TestResult[]) =>
  buildDefects({ criteria, results: { ai: aiResults, deterministic: detResults, assisted: [] }, suspicions: [], comparisons: compare(aiResults, detResults), investigations: [] });

describe('criteria', () => {
  it('splits requirement wording into separately tracked acceptance criteria', () => {
    const ids = deriveCriteria(parseRequirements(demoRequirements())).map((c) => c.id);
    expect(ids.length).toBeGreaterThan(8);
    expect(new Set(ids).size).toBe(ids.length);
    expect(criteria.filter((c) => c.requirementId === 'REQ-CART-01').map((c) => c.feature)).toEqual(['cart.add', 'cart.remove']);
    expect(criteria.find((c) => c.id === 'REQ-CHK-01#checkout.required-fields')?.cases).toEqual(['first name', 'last name', 'postal code']);
  });

  it('does not read a format rule as a list of required fields', () => {
    expect(deriveCriteria(parseRequirements('REQ-CHK-02: Checkout requires a valid email address format.')).map((c) => c.feature)).toEqual(['checkout.email-format']);
  });

  it('keeps a requirement it cannot interpret, so it shows as unverified', () => {
    expect(deriveCriteria(parseRequirements('REQ-X-01: Reports are pleasant to read.')).map((c) => c.feature)).toEqual(['other']);
  });

  it('reads the item from a control name and the page kind from an address', () => {
    expect(controlItem('Add to cart (Blue Mug)')).toEqual({ action: 'add', item: 'Blue Mug' });
    expect(controlItem('Add Blue Mug to cart')).toEqual({ action: 'add', item: 'Blue Mug' });
    expect(controlItem('Remove Blue Mug')).toEqual({ action: 'remove', item: 'Blue Mug' });
    expect(controlItem('Add to cart')).toBeUndefined();
    expect(pageKind('https://x.test/inventory-item.html?id=4')).toBe('detail');
    expect(pageKind('https://x.test/inventory.html')).toBe('listing');
    expect(pageKind('https://x.test/cart.html')).toBe('cart');
  });
});

describe('reconciliation decision matrix', () => {
  const matrix: Array<[string, TestResult[], TestResult[], Category, boolean]> = [
    ['AI pass + Playwright pass', [ai('pass')], [det('pass')], 'verified-pass', false],
    ['AI fail + Playwright fail, same failure', [ai('fail')], [det('fail')], 'matching-failure', false],
    ['AI fail + Playwright fail, different items', [ai('fail')], [det('fail', { items: ['Lamp'], failedItems: ['Lamp'] })], 'different-failures', false],
    ['AI pass + Playwright fail', [ai('pass')], [det('fail')], 'potential-false-negative', true],
    ['AI fail + Playwright pass', [ai('fail')], [det('pass')], 'potential-false-positive', true],
    ['AI untested + Playwright fail', [], [det('fail')], 'missed-by-ai', true],
    ['AI untested + Playwright pass', [], [det('pass')], 'deterministic-only', false],
    ['AI tested + Playwright untested (pass)', [ai('pass')], [], 'ai-only', false],
    ['AI tested + Playwright untested (fail)', [ai('fail')], [], 'ai-only', false],
    ['AI blocked + Playwright pass', [ai('blocked')], [det('pass')], 'unresolved', false],
    ['AI blocked + Playwright fail', [ai('blocked')], [det('fail')], 'unresolved', true],
    ['AI inconclusive + Playwright fail', [ai('inconclusive')], [det('fail')], 'unresolved', true],
    ['AI pass + Playwright blocked', [ai('pass')], [det('blocked')], 'unresolved', true],
    ['AI pass + Playwright inconclusive', [ai('pass')], [det('inconclusive')], 'unresolved', true],
    ['AI fail + Playwright blocked', [ai('fail')], [det('blocked')], 'unresolved', true],
    ['AI untested + Playwright blocked', [], [det('blocked')], 'unresolved', false],
    ['AI blocked + Playwright untested', [ai('blocked')], [], 'unresolved', false],
    ['both blocked', [ai('blocked')], [det('blocked')], 'unresolved', false],
  ];

  it.each(matrix)('%s', (_name, a, d, category, investigate) => {
    const [only, ...more] = compare(a, d);
    expect(more).toEqual([]);
    expect(only).toMatchObject({ category, needsInvestigation: investigate });
  });

  it('calls nothing missed by the AI when no AI explored', () => {
    expect(reconcile(criteria, [], [det('fail')], { ...OPTS, aiRan: false })).toMatchObject([{ category: 'deterministic-only', needsInvestigation: false }]);
  });

  it('never turns an unresolved or disputed cell into a pass', () => {
    const passish: Category[] = ['verified-pass', 'partial-pass'];
    for (const [, a, d, category] of matrix) {
      const unsettled = category === 'unresolved' || category.startsWith('potential');
      if (!unsettled) continue;
      const found = compare(a, d);
      expect(passish).not.toContain(found[0]!.category);
      expect(coverage(criteria, a, d, found).rows.find((r) => r.criterionId === ADD)!.independentlyVerified).toBe(false);
    }
  });

  it('keeps partial coverage partial', () => {
    expect(compare([ai('pass', { weaknesses: ['visibility-only'] })], [det('pass')])[0]!.category).toBe('partial-pass');
    // One item tried where the check exercised two.
    expect(compare([ai('pass')], [det('pass', { items: ['Mug', 'Lamp'] })])[0]!.category).toBe('partial-pass');
  });

  it.each([
    ['another account', { account: { alias: 'other', role: 'Shopper' } }],
    ['another role', { account: { alias: 'buyer', role: 'Admin' } }],
    ['another environment', { origin: 'http://127.0.0.1:9999' }],
    ['another version', { appVersion: '2.0' }],
    ['outdated evidence', { at: '2026-01-01T00:00:00.000Z' }],
  ])('does not compare results from %s', (_name, difference) => {
    const found = compare([ai('pass', difference as Partial<TestResult>)], [det('fail', { appVersion: '1.0' })]);
    expect(found[0]!.category).toBe('non-equivalent');
    expect(found[0]!.reasons.join(' ')).toContain('not comparable');
  });

  it('matches by requirement, criterion, path, variant and case, never by requirement alone', () => {
    const found = compare([ai('pass', { path: 'cart' }, REMOVE)], [det('fail', { path: 'listing' }, REMOVE), det('pass', { path: 'cart' }, REMOVE)]);
    expect(found.map((c) => [c.path, c.category])).toEqual([
      ['cart', 'verified-pass'],
      ['listing', 'missed-by-ai'],
    ]);
    expect(found[1]!.reasons.join(' ')).toContain('another path');
  });

  it('marks a contradiction only when both exercised the same item', () => {
    expect(compare([ai('pass')], [det('fail')])[0]!.contradiction).toBe(true);
    const apart = compare([ai('pass', { items: ['Lamp'] })], [det('fail')])[0]!;
    expect(apart.contradiction).toBe(false);
    expect(apart.reasons.join(' ')).toContain('coverage mismatch');
  });
});

describe('coverage and assertion quality', () => {
  const add = criteria.find((c) => c.id === ADD)!;
  const universe = { items: ['Mug', 'Lamp'], paths: ['listing', 'detail'] };

  it('names what a passing assertion left out', () => {
    expect(assess(add, [ai('pass')], universe)).toEqual({ status: 'partially-tested', weaknesses: ['single-item', 'single-path'], untested: ['detail', 'Lamp'] });
    expect(assess(add, [ai('pass', { weaknesses: ['visibility-only'] })], universe).status).toBe('partially-tested');
    expect(assess(add, [ai('blocked')], universe).status).toBe('blocked');
    expect(assess(add, [ai('inconclusive')], universe).status).toBe('inconclusive');
    expect(assess(add, [], universe).status).toBe('not-tested');
    expect(assess(add, [ai('fail'), ai('pass')], universe).status).toBe('failed');
  });

  it('does not count a repeated check twice', () => {
    const once = assess(add, [ai('pass')], universe);
    const many = assess(add, [ai('pass'), ai('pass'), ai('pass')], universe);
    expect(many).toEqual(once);
    const totals = coverage(criteria, [ai('pass'), ai('pass')], [], compare([ai('pass')], [])).totals;
    expect(totals).toMatchObject({ attempted: 1, ai: 1, deterministic: 0, independentlyVerified: 0, combined: 1 });
  });

  it('reports each source and the verified overlap separately', () => {
    const a = [result('ai', TOTAL, 'pass', { path: 'cart' })];
    const d = [result('deterministic', TOTAL, 'pass', { path: 'cart' }), det('fail')];
    expect(coverage(criteria, a, d, compare(a, d)).totals).toMatchObject({ attempted: 2, ai: 1, deterministic: 2, independentlyVerified: 1, combined: 2 });
  });
});

describe('unified defect registry', () => {
  it('consolidates one failure seen by both and keeps both sources', () => {
    const [a, d] = [ai('fail'), det('fail')];
    const defects = defectsFor([a], [d]);
    expect(defects).toHaveLength(1);
    expect(defects[0]).toMatchObject({ discovery: 'both', status: 'confirmed', originalExecutionId: 'ai-execution', verificationExecutionId: 'det-execution', awaitingReview: false });
    expect(defects[0]!.resultIds.sort()).toEqual([a.id, d.id].sort());
  });

  it('keeps different defects under one requirement apart', () => {
    const defects = defectsFor(
      [],
      [det('fail'), det('fail', {}, REMOVE), det('fail', { path: 'detail' }), det('fail', { failure: 'wrong-value', actual: 'Total is off' }, TOTAL)],
    );
    expect(defects).toHaveLength(4);
    expect(new Set(defects.map((d) => d.id)).size).toBe(4);
  });

  it('does not merge failures on different items found by different sources', () => {
    const defects = defectsFor([ai('fail', { items: ['Lamp'], failedItems: ['Lamp'] })], [det('fail')]);
    expect(defects.map((d) => d.discovery).sort()).toEqual(['ai', 'deterministic']);
  });

  it('merges repeats of one failure without inflating the count', () => {
    expect(defectsFor([], [det('fail'), det('fail'), det('fail')])).toHaveLength(1);
  });

  it('compares console failures by their message', () => {
    const a = ai('fail', { failure: 'console-error', actual: 'Uncaught TypeError at https://x/a.js:10', failedItems: [] });
    expect(sameFailure(a, det('fail', { failure: 'console-error', actual: 'Uncaught TypeError at https://x/a.js:99', failedItems: [] }))).toBe(true);
    expect(sameFailure(a, det('fail', { failure: 'console-error', actual: 'Failed to load resource', failedItems: [] }))).toBe(false);
  });

  it('leaves an unreproduced failure and a model note as suspicions awaiting review', () => {
    const defects = buildDefects({
      criteria,
      results: { ai: [ai('fail', { reproduced: null })], deterministic: [], assisted: [] },
      suspicions: [{ executionId: 'ai-execution', requirementId: 'REQ-CART-01', text: 'The badge looks odd', steps: [], evidence: [] }],
      comparisons: [],
      investigations: [],
    });
    expect(defects.map((d) => [d.status, d.awaitingReview])).toEqual([
      ['suspected', true],
      ['suspected', true],
    ]);
  });

  it('groups repeats of one model note without merging other notes on the same requirement', () => {
    const note = (text: string) => ({ executionId: 'ai-execution', requirementId: 'REQ-CHK-01', text, steps: [], evidence: [] });
    const defects = buildDefects({
      criteria,
      results: { ai: [], deterministic: [], assisted: [] },
      suspicions: [note('Text typed into Last Name appears in First Name'), note('The Last Name field stays empty after typing'), note('The postal code accepts letters')],
      comparisons: [],
      investigations: [],
    });
    expect(defects).toHaveLength(2);
    expect(defects[0]!.title).toContain('noted 2 times');
    expect(defects[0]!.actual).toContain('stays empty');
  });

  it('never downgrades a reproduced deterministic failure the investigation could not reproduce', () => {
    const d = det('fail');
    const comparisons = compare([ai('pass')], [d]);
    const [defect] = buildDefects({
      criteria,
      results: { ai: [], deterministic: [d], assisted: [] },
      suspicions: [],
      comparisons,
      investigations: [{ id: 'I-1', comparisonKey: comparisons[0]!.key, category: 'potential-false-negative', resolution: 'false-positive', status: 'resolved', reason: 'not seen', aiAttempts: 1, actions: 1, costUsd: 0, durationMs: 0, runIds: [] }],
    });
    expect(defect).toMatchObject({ status: 'confirmed', awaitingReview: true });
  });
});

describe('metrics and regression candidates', () => {
  const phases = [
    { name: 'exploration' as const, status: 'completed' as const, durationMs: 10, calls: 5, inputTokens: 100, outputTokens: 10, costUsd: 1 },
    { name: 'investigation' as const, status: 'completed' as const, durationMs: 5, calls: 1, inputTokens: 20, outputTokens: 2, costUsd: 0.1 },
  ];
  const defects = defectsFor([ai('fail')], [det('fail'), det('fail', {}, REMOVE)]);
  const metrics = buildMetrics({ defects, comparisons: [], investigations: [], independentlyVerified: 1, criteria: 4, phases });

  it('keeps independent AI findings separate from what verification added', () => {
    expect(metrics).toMatchObject({ aiFindings: 1, deterministicFindings: 2, overlapping: 1, addedByVerification: 1, confirmedDefects: 2, verifiedCriterionCoveragePct: 25 });
    expect(metrics).toMatchObject({ durationMs: 15, inputTokens: 120, outputTokens: 12, costUsd: 1.1, costPerConfirmedDefectUsd: 0.55 });
  });

  it('claims no accuracy without ground truth and no observed saving', () => {
    expect(metrics.accuracy).toBeNull();
    expect(metrics.savings).toMatchObject({ observedUsd: null, projectedUsd: 0.9 });
    expect(metrics.savings.note).toContain('Projected');
  });

  it('counts only the AI’s own discoveries towards its accuracy', () => {
    const truth = [
      { requirementId: 'REQ-CART-01', feature: 'cart.add' as const },
      { requirementId: 'REQ-CART-01', feature: 'cart.remove' as const },
    ];
    expect(accuracy(defects, truth, 'ai')).toMatchObject({ precision: 1, recall: 0.5 });
    expect(accuracy(defects, truth, 'any')).toMatchObject({ precision: 1, recall: 1, f1: 1 });
  });

  it('proposes candidates only for confirmed defects and strong unverified scenarios', () => {
    const d = det('fail');
    const lonely = result('ai', TOTAL, 'pass', { path: 'cart' });
    const weak = result('ai', 'REQ-CHK-01#checkout.accepts-valid', 'pass', { weaknesses: ['visibility-only'] });
    const results = { ai: [lonely, weak], deterministic: [d], assisted: [] };
    const comparisons = compare(results.ai, results.deterministic);
    const candidates = buildCandidates({
      defects: buildDefects({ criteria, results, suspicions: [], comparisons, investigations: [] }),
      results,
      comparisons,
      requirements,
      targetUrl: 'http://127.0.0.1:4310/',
    });
    expect(candidates.map((c) => [c.requirementId, c.checkId])).toEqual([
      ['REQ-CART-01', 'cart.add'],
      ['REQ-CART-02', undefined],
    ]);
    expect(candidates[0]).toMatchObject({ expected: 'It works', steps: d.steps });
  });
});
