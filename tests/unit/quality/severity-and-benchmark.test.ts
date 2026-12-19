import { describe, expect, it } from 'vitest';
import { benchmarkMetrics, type JudgedFinding, type TruthDefect } from '../../../src/quality/benchmark.ts';
import { DEFAULT_WEIGHTS, parseWeights, toRiskSeverity, weightOf } from '../../../src/quality/severity.ts';
import { ratio } from '../../../src/quality/ratio.ts';

const truth = (id: string, severity: TruthDefect['severity'], detection: TruthDefect['detection']): TruthDefect => ({ id, severity, detection });
const finding = (id: string, severity: JudgedFinding['severity'], verdict: JudgedFinding['verdict']): JudgedFinding => ({ id, severity, verdict });

describe('severity weights', () => {
  it('default to 10 / 5 / 2 / 1', () => {
    expect(DEFAULT_WEIGHTS).toEqual({ critical: 10, high: 5, medium: 2, low: 1 });
    expect(weightOf('critical')).toBe(10);
    expect(weightOf('low')).toBe(1);
  });

  it('map the stored severity names without rewriting them', () => {
    expect(['critical', 'major', 'minor', 'trivial'].map(toRiskSeverity)).toEqual(['critical', 'high', 'medium', 'low']);
    expect(['High', 'MEDIUM', 'low'].map(toRiskSeverity)).toEqual(['high', 'medium', 'low']);
    expect(toRiskSeverity('blocker')).toBeUndefined();
    expect(toRiskSeverity(undefined)).toBeUndefined();
  });

  it('accept overrides, fill omitted severities and reject nonsense', () => {
    expect(parseWeights({ critical: 20 })).toEqual({ ok: true, weights: { critical: 20, high: 5, medium: 2, low: 1 } });
    for (const bad of [{ critical: -1 }, { high: Number.NaN }, { low: 'x' }, { critical: 1, high: 5 }, { critical: 0, high: 0, medium: 0, low: 0 }, { critical: Infinity }]) {
      const r = parseWeights(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('ratio', () => {
  it('is unavailable, never 0 or 100%, when there is nothing to divide by', () => {
    expect(ratio(0, 0).value).toBeNull();
    expect(ratio(3, 4).value).toBe(0.75);
  });
});

describe('benchmark metrics', () => {
  const t = [truth('a', 'critical', 'full'), truth('b', 'critical', 'missed'), truth('c', 'high', 'full'), truth('d', 'high', 'partial'), truth('e', 'medium', 'full'), truth('f', 'low', 'missed')];

  it('reports detection by severity, counting a partial detection as not detected', () => {
    const m = benchmarkMetrics({ truth: t, findings: [] });
    expect(m.detection.bySeverity.critical).toMatchObject({ total: 2, full: 1, missed: 1 });
    expect(m.detection.bySeverity.critical.rate.value).toBe(0.5);
    expect(m.detection.bySeverity.high).toMatchObject({ total: 2, full: 1, partial: 1 });
    expect(m.detection.bySeverity.high.rate.value).toBe(0.5);
    expect(m.detection.bySeverity.low.rate.value).toBe(0);
    expect(m.detection.overall).toMatchObject({ numerator: 3, denominator: 6 });
    expect(m.falseNegatives).toBe(2);
    expect(m.partialDetections).toBe(1);
  });

  it('weights detection by severity, with and without partial credit', () => {
    const m = benchmarkMetrics({ truth: t, findings: [] });
    // possible = 10+10+5+5+2+1 = 33. strict earned = a 10 + c 5 + e 2 = 17. with half credit for d: +2.5
    expect(m.detection.riskWeightedStrict).toMatchObject({ earned: 17, possible: 33 });
    expect(m.detection.riskWeighted.earned).toBe(19.5);
    expect(m.detection.riskWeighted.value).toBeCloseTo(19.5 / 33, 6);
  });

  it('honours custom weights', () => {
    const m = benchmarkMetrics({ truth: t, findings: [], weights: { critical: 100, high: 5, medium: 2, low: 1 } });
    expect(m.detection.riskWeightedStrict.possible).toBe(100 + 100 + 5 + 5 + 2 + 1);
    expect(m.detection.riskWeightedStrict.earned).toBe(100 + 5 + 2);
  });

  it('weighs a false critical claim above a false low one in weighted precision', () => {
    const f = [finding('1', 'critical', 'true-positive'), finding('2', 'low', 'true-positive'), finding('3', 'critical', 'false-positive'), finding('4', 'low', 'false-positive')];
    const m = benchmarkMetrics({ truth: [], findings: f });
    expect(m.precision.overall.value).toBe(0.5);
    expect(m.precision.weighted).toMatchObject({ earned: 11, possible: 22, value: 0.5 });
    const worse = benchmarkMetrics({ truth: [], findings: [finding('1', 'low', 'true-positive'), finding('2', 'critical', 'false-positive')] });
    expect(worse.precision.weighted.value).toBeCloseTo(1 / 11, 6);
    expect(worse.precision.overall.value).toBe(0.5);
  });

  it('reports precision by severity and leaves empty severities unavailable', () => {
    const m = benchmarkMetrics({ truth: [], findings: [finding('1', 'high', 'true-positive'), finding('2', 'high', 'false-positive'), finding('3', 'high', 'true-positive')] });
    expect(m.precision.bySeverity.high.precision.value).toBeCloseTo(2 / 3, 6);
    expect(m.precision.bySeverity.critical.precision.value).toBeNull();
  });

  it('keeps duplicates, valid-but-unlisted and inconclusive findings out of precision', () => {
    const m = benchmarkMetrics({
      truth: [],
      findings: [finding('1', 'high', 'true-positive'), finding('2', 'high', 'duplicate'), finding('3', 'medium', 'valid-additional'), finding('4', 'low', 'inconclusive'), finding('5', 'high', 'false-positive')],
    });
    expect(m.precision.overall).toMatchObject({ numerator: 1, denominator: 2 });
    expect(m.findings).toMatchObject({ total: 5, unique: 4, duplicates: 1, validAdditional: 1, inconclusive: 1 });
    expect(m.findings.duplicateRate.value).toBe(0.2);
    expect(m.falsePositives).toBe(1);
  });

  it('does not weight a finding whose severity was not recorded, and says so', () => {
    const m = benchmarkMetrics({ truth: [], findings: [finding('1', undefined, 'true-positive'), finding('2', 'high', 'true-positive')] });
    expect(m.precision.unweighted).toBe(1);
    expect(m.precision.weighted).toMatchObject({ earned: 5, possible: 5 });
    expect(m.precision.overall.denominator).toBe(2);
  });

  it('is unavailable, not perfect, with no findings and no known defects', () => {
    const m = benchmarkMetrics({ truth: [], findings: [] });
    expect(m.detection.overall.value).toBeNull();
    expect(m.detection.riskWeighted.value).toBeNull();
    expect(m.precision.overall.value).toBeNull();
    expect(m.precision.weighted.value).toBeNull();
    expect(m.incorrectPass.rate.value).toBeNull();
    expect(m.criticalCoverage.value).toBeNull();
    expect(m.costPerAcceptedDefectUsd).toBeNull();
  });

  it('counts passes recorded on workflows that are in fact broken', () => {
    const m = benchmarkMetrics({
      truth: [],
      findings: [],
      passes: [
        { requirementId: 'R1', critical: true, truth: 'defective' },
        { requirementId: 'R2', critical: true, truth: 'clean' },
        { requirementId: 'R3', critical: false, truth: 'defective' },
        { requirementId: 'R4', critical: false, truth: 'clean' },
      ],
    });
    expect(m.incorrectPass).toMatchObject({ judged: 4, incorrect: 2, criticalJudged: 2, criticalIncorrect: 1 });
    expect(m.incorrectPass.rate.value).toBe(0.5);
  });

  it('measures critical requirement coverage only from conclusive checks', () => {
    const m = benchmarkMetrics({
      truth: [],
      findings: [],
      requirements: [{ id: 'A', critical: true }, { id: 'B', critical: true }, { id: 'C', critical: true }, { id: 'D', critical: false }],
      checks: [
        { requirementId: 'A', status: 'pass' },
        { requirementId: 'B', status: 'inconclusive' },
        { requirementId: 'C', status: 'fail' },
        { requirementId: 'D', status: 'pass' },
      ],
    });
    expect(m.criticalCoverage).toMatchObject({ numerator: 2, denominator: 3 });
  });

  it('divides cost by accepted defects and is unavailable without either', () => {
    const f = [finding('1', 'high', 'true-positive'), finding('2', 'high', 'true-positive'), finding('3', 'high', 'duplicate')];
    expect(benchmarkMetrics({ truth: [], findings: f, costUsd: 1.5 }).costPerAcceptedDefectUsd).toBe(0.75);
    expect(benchmarkMetrics({ truth: [], findings: f, costUsd: null }).costPerAcceptedDefectUsd).toBeNull();
    expect(benchmarkMetrics({ truth: [], findings: [finding('1', 'high', 'false-positive')], costUsd: 2 }).costPerAcceptedDefectUsd).toBeNull();
    expect(benchmarkMetrics({ truth: [], findings: f, costUsd: 0 }).costPerAcceptedDefectUsd).toBe(0);
  });
});
