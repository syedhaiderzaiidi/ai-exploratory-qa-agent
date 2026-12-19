import { describe, expect, it } from 'vitest';
import { benchmarkInputForRun, evaluationFor, mergeBenchmarkInputs, riskMetricsForRuns, SEEDED_SEVERITY } from '../../../src/evaluator/risk.ts';
import { GROUND_TRUTH } from '../../../src/evaluator/ground-truth.ts';
import { scoreRun } from '../../../src/evaluator/score.ts';
import { benchmarkMetrics } from '../../../src/quality/benchmark.ts';
import { finding, run } from '../../support/quality-fixtures.ts';

const demoRun = (findings: ReturnType<typeof finding>[], checks: ReturnType<typeof run>['checks'] = []) =>
  run(
    {
      requirements: [
        { id: 'REQ-CART-02', text: 'total', category: 'cart' },
        { id: 'REQ-SEARCH-01', text: 'search', category: 'search' },
        { id: 'REQ-CHK-02', text: 'email', category: 'checkout' },
      ],
      checks,
    },
    findings,
  );
const total = finding({ id: 'F1', requirementId: 'REQ-CART-02', checkType: 'total_equals_sum', severity: 'critical' });
const email = finding({ id: 'F2', requirementId: 'REQ-CHK-02', checkType: 'submission_rejected', severity: 'major' });
const check = (requirementId: string, checkType: ReturnType<typeof run>['checks'][number]['checkType'], status: 'pass' | 'fail' = 'pass') => ({ stepIndex: 1, checkType, requirementId, status, expected: '', actual: '', url: '' });

describe('evaluator risk layer', () => {
  it('gives every seeded defect a severity and leaves the original scoring alone', () => {
    expect(Object.keys(SEEDED_SEVERITY).sort()).toEqual(GROUND_TRUTH.map((d) => d.id).sort());
    const report = demoRun([total]);
    const before = JSON.stringify(scoreRun(report, ['cart-total-drops-line', 'search-case-sensitive']));
    benchmarkInputForRun(report, ['cart-total-drops-line', 'search-case-sensitive']);
    expect(JSON.stringify(scoreRun(report, ['cart-total-drops-line', 'search-case-sensitive']))).toBe(before);
  });

  it('judges findings and detections against the switched-on defects', () => {
    const input = benchmarkInputForRun(demoRun([total, email]), ['cart-total-drops-line', 'search-case-sensitive']);
    expect(input.truth).toEqual([
      { id: 'cart-total-drops-line', severity: 'critical', detection: 'full' },
      { id: 'search-case-sensitive', severity: 'low', detection: 'missed' },
    ]);
    expect(input.findings.map((f) => [f.id, f.verdict])).toEqual([['F1', 'true-positive'], ['F2', 'false-positive']]);
    const m = benchmarkMetrics(input);
    expect(m.falseNegatives).toBe(1);
    expect(m.falsePositives).toBe(1);
    expect(m.detection.riskWeightedStrict).toMatchObject({ earned: 10, possible: 11 });
  });

  it('counts a second finding of the same seeded defect as a duplicate, not a false positive', () => {
    const again = finding({ id: 'F9', requirementId: 'REQ-CART-02', checkType: 'total_equals_sum', severity: 'critical' });
    const m = benchmarkMetrics(benchmarkInputForRun(demoRun([total, again]), ['cart-total-drops-line']));
    expect(m.findings).toMatchObject({ total: 2, unique: 1, duplicates: 1 });
    expect(m.falsePositives).toBe(0);
    expect(m.precision.overall.value).toBe(1);
  });

  it('reports a defect only suspected, never confirmed, as a partial detection', () => {
    const suspected = finding({ id: 'S1', classification: 'suspected-defect', requirementId: 'REQ-CART-02', checkType: 'total_equals_sum' });
    expect(benchmarkInputForRun(demoRun([suspected]), ['cart-total-drops-line']).truth[0]!.detection).toBe('partial');
  });

  it('flags a pass recorded while the seeded defect was on as an incorrect pass, and a pass with it off as correct', () => {
    const passOnBroken = benchmarkInputForRun(demoRun([], [check('REQ-CART-02', 'total_equals_sum')]), ['cart-total-drops-line']);
    expect(passOnBroken.passes).toEqual([{ requirementId: 'REQ-CART-02', critical: true, truth: 'defective' }]);
    const m = benchmarkMetrics(passOnBroken);
    expect(m.incorrectPass).toMatchObject({ incorrect: 1, criticalIncorrect: 1 });
    const passOnClean = benchmarkInputForRun(demoRun([], [check('REQ-CART-02', 'total_equals_sum')]), []);
    expect(passOnClean.passes).toEqual([{ requirementId: 'REQ-CART-02', critical: true, truth: 'clean' }]);
  });

  it('does not call a check a wrong pass when it also failed in the state that exposes the defect', () => {
    const input = benchmarkInputForRun(demoRun([], [check('REQ-CART-02', 'total_equals_sum'), check('REQ-CART-02', 'total_equals_sum', 'fail')]), ['cart-total-drops-line']);
    expect(input.passes).toEqual([]);
  });

  it('judges no pass where the true state of the check is unknown', () => {
    expect(benchmarkInputForRun(demoRun([], [check('REQ-UNKNOWN', 'text_visible')]), []).passes).toEqual([]);
  });

  it('fails the trust gates when a critical defect is missed, whatever else was found', () => {
    const e = evaluationFor({ id: 'eval-1', title: 't', origin: 'offline-replay', groundTruth: 'demo store', runs: [{ report: demoRun([email]), active: ['cart-total-drops-line', 'checkout-accepts-invalid-email'], key: 'r1' }] });
    expect(e.verdict.result).toBe('failed');
    expect(e.verdict.failedCritical).toContain('critical-detection');
    expect(e.origin).toBe('offline-replay');
  });

  it('merges several runs without letting their identifiers collide', () => {
    const a = benchmarkInputForRun(demoRun([total]), ['cart-total-drops-line'], undefined, 'a');
    const b = benchmarkInputForRun(demoRun([]), ['cart-total-drops-line'], undefined, 'b');
    const merged = mergeBenchmarkInputs([a, b]);
    expect(merged.truth.map((t) => t.id)).toEqual(['a:cart-total-drops-line', 'b:cart-total-drops-line']);
    const m = riskMetricsForRuns([{ report: demoRun([total]), active: ['cart-total-drops-line'], key: 'a' }, { report: demoRun([]), active: ['cart-total-drops-line'], key: 'b' }]);
    expect(m.detection.bySeverity.critical).toMatchObject({ total: 2, full: 1, missed: 1 });
  });
});
