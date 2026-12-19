import { describe, expect, it } from 'vitest';
import { coverageFromHybrid, coverageFromRun } from '../../../src/quality/coverage.ts';
import { liveMetrics } from '../../../src/quality/live.ts';
import { recordsFromHybrid, recordsFromRun } from '../../../src/quality/records.ts';
import { defect, finding, hybrid, liveRun, result, run } from '../../support/quality-fixtures.ts';

const keys = (o: unknown, out: string[] = []): string[] => {
  if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o)) {
      out.push(k);
      keys(v, out);
    }
  }
  return out;
};

describe('live exploratory metrics', () => {
  const records = recordsFromRun(
    liveRun([
      finding({ id: 'a', severity: 'critical', discoverySource: 'ai-check' }),
      finding({ id: 'b', severity: 'major', discoverySource: 'audit', occurrences: 3 }),
      finding({ id: 'c', severity: 'minor', discoverySource: 'ai-suspicion', classification: 'suspected-defect', verificationStatus: 'not-attempted' }),
    ]),
    { a: [{ action: 'approve', at: '2026-12-01T10:10:00.000Z', openedAt: '2026-12-01T10:08:00.000Z' }], c: [{ action: 'reject', at: '2026-12-01T10:12:00.000Z' }] },
  );

  it('contains no recall, detection rate, false-negative or missed-defect figure at all', () => {
    const m = liveMetrics({ records, costUsd: 1.5 });
    const all = keys(m).join(' ').toLowerCase();
    expect(all).not.toMatch(/recall|missed|falsenegative|detectionrate|truepositive|sensitivity/);
    expect(m.kind).toBe('live');
    expect(m.basis).toMatch(/not calculated/);
  });

  it('counts unique and duplicate reports, and states and severities', () => {
    const m = liveMetrics({ records });
    expect(m.findings.reports).toBe(5); // 1 + 3 + 1
    expect(m.findings.unique).toBe(3);
    expect(m.findings.duplicates).toBe(2);
    expect(m.findings.byState).toMatchObject({ 'human-accepted': 1, 'reproduced-verified': 1, rejected: 1 });
    expect(m.findings.bySeverity).toMatchObject({ critical: 1, high: 1, medium: 0 });
    expect(m.findings.byDiscovery).toEqual({ ai: 2, deterministic: 1 });
  });

  it('weights accepted defects only and names them', () => {
    const m = liveMetrics({ records });
    expect(m.accepted).toMatchObject({ defects: 2, humanAccepted: 1, verified: 1, riskWeightedFindings: 15 });
  });

  it('computes cost per accepted defect from accepted defects only, and is unavailable otherwise', () => {
    expect(liveMetrics({ records, costUsd: 3 }).costPerAcceptedDefectUsd).toBe(3);
    expect(liveMetrics({ records, costUsd: 3 }).costPerVerifiedDefectUsd).toBe(1.5);
    expect(liveMetrics({ records, costUsd: null }).costPerAcceptedDefectUsd).toBeNull();
    expect(liveMetrics({ records: records.filter((r) => r.state !== 'human-accepted'), costUsd: 3 }).costPerAcceptedDefectUsd).toBeNull();
    expect(liveMetrics({ records: [], costUsd: 3 }).costPerVerifiedDefectUsd).toBeNull();
  });

  it('measures reviewer acceptance over reviewed findings only, and review time only where recorded', () => {
    const m = liveMetrics({ records });
    expect(m.reviewerAcceptance).toMatchObject({ numerator: 1, denominator: 2, value: 0.5 });
    expect(m.reviewTime).toEqual({ averageMs: 120_000, timed: 1, total: 2 });
    const none = liveMetrics({ records: recordsFromRun(liveRun()) });
    expect(none.reviewerAcceptance.value).toBeNull();
    expect(none.reviewTime).toEqual({ averageMs: null, timed: 0, total: 0 });
  });

  it('reports no severity as unrated rather than guessing one', () => {
    const odd = recordsFromRun(liveRun([finding({ severity: 'blocker' as never, discoverySource: 'audit' })]));
    expect(liveMetrics({ records: odd }).findings.bySeverity.unrated).toBe(1);
  });
});

describe('requirement coverage', () => {
  it('classes requirements from checks and never calls an unchecked one passed', () => {
    const c = coverageFromRun(run({ requirements: [...run().requirements, { id: 'REQ-UI-01', text: 'No console errors', category: 'ui' }] }));
    const by = Object.fromEntries(c.rows.map((r) => [r.id, r.status]));
    expect(by).toEqual({ 'REQ-CART-02': 'failed', 'REQ-SEARCH-01': 'passed', 'REQ-UI-01': 'untested' });
    expect(c.byStatus).toMatchObject({ failed: 1, passed: 1, untested: 1 });
  });

  it('measures critical workflow coverage by category and by explicit id', () => {
    const c = coverageFromRun(run());
    expect(c.critical).toMatchObject({ total: 1 });
    expect(c.critical.covered).toMatchObject({ numerator: 1, denominator: 1 });
    const cfg = { weights: { critical: 10, high: 5, medium: 2, low: 1 }, partialCredit: 0.5, criticalCategories: [], criticalRequirementIds: ['REQ-SEARCH-01'], gates: coverageFromRunGates() };
    expect(coverageFromRun(run(), cfg).rows.find((r) => r.id === 'REQ-SEARCH-01')!.critical).toBe(true);
    expect(coverageFromRun(run(), cfg).rows.find((r) => r.id === 'REQ-CART-02')!.critical).toBe(false);
  });

  it('puts untested critical workflows ahead of everything else', () => {
    const r = run({
      requirements: [{ id: 'R-A', text: 'a', category: 'checkout' }, { id: 'R-B', text: 'b', category: 'search' }, { id: 'R-C', text: 'c', category: 'cart' }],
      checks: [{ stepIndex: 1, checkType: 'total_equals_sum', requirementId: 'R-C', status: 'pass', expected: '', actual: '', url: '' }],
    });
    const c = coverageFromRun(r);
    expect(c.priorities.map((p) => p.id)).toEqual(['R-A', 'R-B']);
    expect(c.priorities[0]!.priority).toBe(10);
    expect(c.priorities[1]!.priority).toBe(2);
  });

  it('lists results standing without independent verification', () => {
    const h = hybrid([defect()], undefined, {
      coverage: {
        rows: [
          { criterionId: 'REQ-CART-02#cart.total', requirementId: 'REQ-CART-02', text: 't', ai: 'passed', deterministic: 'not-tested', combined: 'passed', independentlyVerified: false, aiWeaknesses: [], untested: [] },
          { criterionId: 'REQ-SEARCH-01#search.match', requirementId: 'REQ-SEARCH-01', text: 's', ai: 'passed', deterministic: 'passed', combined: 'passed', independentlyVerified: true, aiWeaknesses: [], untested: [] },
        ],
        totals: { criteria: 2, attempted: 2, ai: 2, deterministic: 1, independentlyVerified: 1, combined: 2 },
      },
    });
    const c = coverageFromHybrid(h);
    expect(c.missingEvidence.map((r) => r.id)).toEqual(['REQ-CART-02']);
    expect(c.rows.find((r) => r.id === 'REQ-SEARCH-01')!.gap).toBeNull();
  });

  it('marks a requirement only partly exercised as partial', () => {
    const h = hybrid([], undefined, {
      coverage: {
        rows: [
          { criterionId: 'a', requirementId: 'REQ-CART-02', text: '', ai: 'passed', deterministic: 'passed', combined: 'passed', independentlyVerified: true, aiWeaknesses: [], untested: [] },
          { criterionId: 'b', requirementId: 'REQ-CART-02', text: '', ai: 'not-tested', deterministic: 'not-tested', combined: 'not-tested', independentlyVerified: false, aiWeaknesses: [], untested: [] },
        ],
        totals: { criteria: 2, attempted: 1, ai: 1, deterministic: 1, independentlyVerified: 1, combined: 1 },
      },
    });
    expect(coverageFromHybrid(h).rows.find((r) => r.id === 'REQ-CART-02')!.status).toBe('partial');
  });
});

function coverageFromRunGates() {
  return { 'critical-detection': { enabled: true, critical: true, threshold: 1 }, 'high-detection': { enabled: true, critical: false, threshold: 0.9 }, 'weighted-precision': { enabled: true, critical: false, threshold: 0.95 }, 'critical-incorrect-passes': { enabled: true, critical: true, threshold: 0 }, 'evidence-reproducible': { enabled: true, critical: true, threshold: 0 } };
}

describe('hybrid records feed the same metrics', () => {
  it('counts a verified hybrid defect as accepted', () => {
    const m = liveMetrics({ records: recordsFromHybrid(hybrid([defect(), defect({ id: 'D-2', awaitingReview: true })]), {}), costUsd: 1.5 });
    expect(m.accepted.defects).toBe(1);
    expect(result().id).toBe('r1');
  });
});
