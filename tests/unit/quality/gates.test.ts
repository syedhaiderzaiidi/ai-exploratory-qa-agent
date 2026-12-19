import { describe, expect, it } from 'vitest';
import { benchmarkMetrics, type JudgedFinding, type TruthDefect } from '../../../src/quality/benchmark.ts';
import { DEFAULT_QUALITY_CONFIG, parseQualityConfig } from '../../../src/quality/config.ts';
import { evaluateGates, TRUST_SCOPE_NOTICE, type GateContext } from '../../../src/quality/gates.ts';

const t = (id: string, severity: TruthDefect['severity'], detection: TruthDefect['detection'] = 'full'): TruthDefect => ({ id, severity, detection });
const tp = (id: string, severity: JudgedFinding['severity'] = 'high'): JudgedFinding => ({ id, severity, verdict: 'true-positive' });
const fp = (id: string, severity: JudgedFinding['severity'] = 'high'): JudgedFinding => ({ id, severity, verdict: 'false-positive' });

/** n high-severity defects, `found` of them detected. */
const highs = (n: number, found: number) => Array.from({ length: n }, (_, i) => t(`h${i}`, 'high', i < found ? 'full' : 'missed'));
const gate = (v: ReturnType<typeof evaluateGates>, id: string) => v.gates.find((g) => g.id === id)!;
const ctx = (over: Partial<GateContext>): GateContext => ({ runComplete: true, accepted: [], ...over });

describe('default thresholds', () => {
  it('are 100% critical, 90% high, 95% weighted precision, zero critical incorrect passes, evidence required', () => {
    const g = DEFAULT_QUALITY_CONFIG.gates;
    expect(g['critical-detection'].threshold).toBe(1);
    expect(g['high-detection'].threshold).toBe(0.9);
    expect(g['weighted-precision'].threshold).toBe(0.95);
    expect(g['critical-incorrect-passes'].threshold).toBe(0);
    expect(g['evidence-reproducible'].enabled).toBe(true);
  });
});

describe('boundary values', () => {
  it('passes high-severity detection at exactly 90% and fails just below', () => {
    const exactly = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: highs(10, 9), findings: [] }) }));
    expect(gate(exactly, 'high-detection')).toMatchObject({ result: 'passed', measured: 0.9 });
    const below = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: highs(20, 17), findings: [] }) })); // 85%
    expect(gate(below, 'high-detection').result).toBe('failed');
    const justBelow = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: highs(1000, 899), findings: [] }) })); // 89.9%
    expect(gate(justBelow, 'high-detection').result).toBe('failed');
  });

  it('passes critical detection only at 100%', () => {
    const all = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [t('c1', 'critical'), t('c2', 'critical')], findings: [] }) }));
    expect(gate(all, 'critical-detection').result).toBe('passed');
    const most = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: Array.from({ length: 20 }, (_, i) => t(`c${i}`, 'critical', i === 0 ? 'missed' : 'full')), findings: [] }) })); // 95%
    expect(gate(most, 'critical-detection').result).toBe('failed');
  });

  it('does not count a partial detection as a detection', () => {
    const v = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [t('c1', 'critical', 'partial')], findings: [] }) }));
    expect(gate(v, 'critical-detection').result).toBe('failed');
  });

  it('passes weighted precision at exactly 95% and fails at 94.9%', () => {
    // all high (weight 5): 19 correct, 1 wrong = 95%
    const at = benchmarkMetrics({ truth: [], findings: [...Array.from({ length: 19 }, (_, i) => tp(`t${i}`)), fp('f1')] });
    expect(gate(evaluateGates(ctx({ benchmark: at })), 'weighted-precision')).toMatchObject({ result: 'passed', measured: 0.95 });
    const under = benchmarkMetrics({ truth: [], findings: [...Array.from({ length: 949 }, (_, i) => tp(`t${i}`)), ...Array.from({ length: 51 }, (_, i) => fp(`f${i}`))] });
    expect(gate(evaluateGates(ctx({ benchmark: under })), 'weighted-precision').result).toBe('failed');
  });

  it('fails on one incorrect pass on a known critical workflow', () => {
    const passes = (wrong: number) => [...Array.from({ length: wrong }, (_, i) => ({ requirementId: `W${i}`, critical: true, truth: 'defective' as const })), { requirementId: 'OK', critical: true, truth: 'clean' as const }];
    expect(gate(evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [], findings: [], passes: passes(0) }) })), 'critical-incorrect-passes').result).toBe('passed');
    expect(gate(evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [], findings: [], passes: passes(1) }) })), 'critical-incorrect-passes').result).toBe('failed');
  });

  it('ignores incorrect passes on workflows that are not critical', () => {
    const b = benchmarkMetrics({ truth: [], findings: [], passes: [{ requirementId: 'X', critical: false, truth: 'defective' }] });
    expect(gate(evaluateGates(ctx({ benchmark: b })), 'critical-incorrect-passes').result).toBe('not-applicable');
  });
});

describe('a failed critical gate decides the verdict', () => {
  it('fails the whole verdict whatever the aggregate scores are', () => {
    // 99 of 100 mixed defects found, perfect precision, but one critical defect missed.
    const truth = [t('c1', 'critical', 'missed'), ...Array.from({ length: 99 }, (_, i) => t(`l${i}`, 'low'))];
    const findings = Array.from({ length: 99 }, (_, i) => tp(`f${i}`, 'low'));
    const b = benchmarkMetrics({ truth, findings });
    expect(b.detection.overall.value).toBe(0.99);
    expect(b.precision.weighted.value).toBe(1);
    const v = evaluateGates(ctx({ benchmark: b }));
    expect(v.result).toBe('failed');
    expect(v.failedCritical).toEqual(['critical-detection']);
    expect(v.summary).toMatch(/critical gate/);
    expect(v.summary).toMatch(/No aggregate score can offset this/);
  });

  it('passes only when every applicable gate passes', () => {
    const b = benchmarkMetrics({ truth: [t('c1', 'critical'), ...highs(10, 9)], findings: [tp('f1', 'critical'), tp('f2', 'high')], passes: [{ requirementId: 'W', critical: true, truth: 'clean' }] });
    const v = evaluateGates(ctx({ benchmark: b, accepted: [{ id: 'D-1', reproducible: true }] }));
    expect(v.gates.map((g) => g.result)).toEqual(['passed', 'passed', 'passed', 'passed', 'passed']);
    expect(v.result).toBe('passed');
  });

  it('also fails on a failed non-critical gate, but names it as such', () => {
    const v = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [t('c1', 'critical'), ...highs(10, 5)], findings: [] }) }));
    expect(v.result).toBe('failed');
    expect(v.failedCritical).toEqual([]);
  });

  it('can be made stricter or looser by configuration', () => {
    const b = benchmarkMetrics({ truth: highs(10, 8), findings: [] });
    const loose = parseQualityConfig({ gates: { 'high-detection': { threshold: 0.8 } } });
    if (!loose.ok) throw new Error(loose.errors.join());
    expect(gate(evaluateGates(ctx({ benchmark: b }), loose.config), 'high-detection').result).toBe('passed');
    expect(gate(evaluateGates(ctx({ benchmark: b })), 'high-detection').result).toBe('failed');
  });
});

describe('missing ground truth', () => {
  it('marks detection and precision gates not applicable, never passed, and the verdict inconclusive', () => {
    const v = evaluateGates(ctx({ benchmark: null, accepted: [{ id: 'D-1', reproducible: true }] }));
    for (const id of ['critical-detection', 'high-detection', 'weighted-precision', 'critical-incorrect-passes']) {
      expect(gate(v, id)).toMatchObject({ result: 'not-applicable', basis: 'no-ground-truth' });
    }
    expect(gate(v, 'evidence-reproducible').result).toBe('passed');
    expect(v.result).toBe('inconclusive');
  });

  it('is not applicable overall when nothing could be assessed at all', () => {
    expect(evaluateGates(ctx({ benchmark: null })).result).toBe('not-applicable');
  });

  it('does not penalise a known defect list that holds no critical defect', () => {
    const v = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: highs(10, 10), findings: [tp('f1')] }) }));
    expect(gate(v, 'critical-detection')).toMatchObject({ result: 'not-applicable', basis: 'nothing-to-measure' });
    expect(v.result).toBe('passed');
  });
});

describe('inconclusive evidence', () => {
  it('does not let a cut-short run pass a detection gate, but lets it fail', () => {
    const good = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [t('c1', 'critical')], findings: [] }), runComplete: false }));
    expect(gate(good, 'critical-detection').result).toBe('inconclusive');
    expect(good.result).toBe('inconclusive');
    const bad = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [t('c1', 'critical', 'missed')], findings: [] }), runComplete: false }));
    expect(gate(bad, 'critical-detection').result).toBe('failed');
  });
});

describe('reproducible evidence on accepted defects', () => {
  it('fails when an accepted defect cannot be reproduced and names it', () => {
    const v = evaluateGates(ctx({ accepted: [{ id: 'D-ok', reproducible: true }, { id: 'D-bad', reproducible: false }] }));
    expect(gate(v, 'evidence-reproducible').result).toBe('failed');
    expect(gate(v, 'evidence-reproducible').detail).toMatch(/D-bad/);
    expect(v.result).toBe('failed');
    expect(v.failedCritical).toContain('evidence-reproducible');
  });

  it('is inconclusive when it could not be checked, and not applicable with nothing accepted', () => {
    expect(gate(evaluateGates(ctx({ accepted: [{ id: 'D-1', reproducible: null }] })), 'evidence-reproducible').result).toBe('inconclusive');
    expect(gate(evaluateGates(ctx({})), 'evidence-reproducible').result).toBe('not-applicable');
  });
});

describe('agent reliability is not release readiness', () => {
  it('says so on every verdict and never approves a release', () => {
    const verdicts = [
      evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [t('c1', 'critical')], findings: [tp('f')] }) })),
      evaluateGates(ctx({ benchmark: null })),
      evaluateGates(ctx({ accepted: [{ id: 'x', reproducible: false }] })),
    ];
    for (const v of verdicts) {
      expect(v.scope).toBe('agent-reliability');
      expect(v.notice).toBe(TRUST_SCOPE_NOTICE);
      const text = JSON.stringify({ ...v, notice: '' });
      expect(text).not.toMatch(/approved for release|safe to (release|ship|deploy)|ready (for|to) (release|ship|deploy)(?!\.)|release approved|go[- ]live approved/i);
    }
    expect(TRUST_SCOPE_NOTICE).toMatch(/does not say whether the application is ready to release/);
  });
});

describe('configuration validation', () => {
  it('rejects out-of-range thresholds and weights', () => {
    expect(parseQualityConfig({ gates: { 'high-detection': { threshold: 1.5 } } }).ok).toBe(false);
    expect(parseQualityConfig({ gates: { 'critical-incorrect-passes': { threshold: 0.5 } } }).ok).toBe(false);
    expect(parseQualityConfig({ weights: { critical: -5 } }).ok).toBe(false);
    expect(parseQualityConfig({ partialCredit: 2 }).ok).toBe(false);
    expect(parseQualityConfig({ gates: { nonsense: { threshold: 1 } } }).ok).toBe(false);
  });

  it('can switch a gate off, which then reports not applicable with the reason', () => {
    const c = parseQualityConfig({ gates: { 'weighted-precision': { enabled: false } } });
    if (!c.ok) throw new Error(c.errors.join());
    const v = evaluateGates(ctx({ benchmark: benchmarkMetrics({ truth: [], findings: [fp('x')] }) }), c.config);
    expect(gate(v, 'weighted-precision')).toMatchObject({ result: 'not-applicable', basis: 'disabled' });
  });
});

describe('partial weight overrides', () => {
  it('keep the defaults for severities that were left out', () => {
    const c = parseQualityConfig({ weights: { critical: 20 } });
    expect(c.ok && c.config.weights).toEqual({ critical: 20, high: 5, medium: 2, low: 1 });
  });
});
