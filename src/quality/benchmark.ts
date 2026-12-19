import { ratio, round, type Ratio } from './ratio.ts';
import { DEFAULT_WEIGHTS, RISK_SEVERITIES, emptyBySeverity, weightOf, type RiskSeverity, type SeverityWeights } from './severity.ts';

/**
 * Benchmark metrics: how the agent did against a defect list that someone else
 * established. These need ground truth and are meaningless without it. Live
 * testing of an unfamiliar application uses `live.ts`, which has no recall.
 *
 * Nothing here knows a particular application. The caller matches findings to
 * the known defects (the evaluator does for the demo store; an offline replay
 * reads recorded judgments) and passes the outcome in.
 */

export type Detection = 'full' | 'partial' | 'missed';

export interface TruthDefect {
  id: string;
  severity: RiskSeverity;
  detection: Detection;
}

export type FindingVerdict =
  /** First finding that matches a known defect. */
  | 'true-positive'
  /** A claim the known defect list does not support. */
  | 'false-positive'
  /** Another report of something already counted. */
  | 'duplicate'
  /** Real, but not on the known list: neither rewarded nor penalised by the key. */
  | 'valid-additional'
  /** The agent said it could not tell. */
  | 'inconclusive';

export interface JudgedFinding {
  id: string;
  /** Severity the agent gave it. `undefined` when not recorded. */
  severity: RiskSeverity | undefined;
  verdict: FindingVerdict;
  truthId?: string;
}

/** A pass the agent recorded on a workflow whose true state is known. */
export interface JudgedPass {
  requirementId: string;
  critical: boolean;
  truth: 'defective' | 'clean';
}

export interface RequirementCheck {
  requirementId: string;
  status: 'pass' | 'fail' | 'error' | 'inconclusive';
}

export interface BenchmarkInput {
  truth: TruthDefect[];
  findings: JudgedFinding[];
  passes?: JudgedPass[];
  requirements?: Array<{ id: string; critical: boolean }>;
  checks?: RequirementCheck[];
  costUsd?: number | null;
  weights?: SeverityWeights;
  /** Share of a defect's weight earned by a partial detection in `riskWeightedDetection`. The strict figure ignores it. */
  partialCredit?: number;
}

export interface SeverityDetection {
  total: number;
  full: number;
  partial: number;
  missed: number;
  /** Fully detected / seeded. A partial detection is not a detection. */
  rate: Ratio;
}

export interface SeverityPrecision {
  truePositives: number;
  falsePositives: number;
  precision: Ratio;
}

export interface BenchmarkMetrics {
  kind: 'benchmark';
  weights: SeverityWeights;
  partialCredit: number;
  detection: {
    bySeverity: Record<RiskSeverity, SeverityDetection>;
    overall: Ratio;
    /** Weight earned / weight available, partial detections earning `partialCredit`. */
    riskWeighted: { value: number | null; earned: number; possible: number };
    /** Same, full detections only. */
    riskWeightedStrict: { value: number | null; earned: number; possible: number };
  };
  precision: {
    overall: Ratio;
    /** Each finding weighs what its reported severity weighs, so a false "critical" costs the most. */
    weighted: { value: number | null; earned: number; possible: number };
    bySeverity: Record<RiskSeverity, SeverityPrecision>;
    /** Findings with no recorded severity cannot be weighted. They are counted here, not guessed. */
    unweighted: number;
  };
  falsePositives: number;
  falseNegatives: number;
  partialDetections: number;
  findings: {
    total: number;
    unique: number;
    duplicates: number;
    duplicateRate: Ratio;
    validAdditional: number;
    inconclusive: number;
  };
  incorrectPass: {
    judged: number;
    incorrect: number;
    rate: Ratio;
    /** Passes the agent recorded on critical workflows whose true state is known. */
    criticalJudged: number;
    criticalIncorrect: number;
  };
  criticalCoverage: Ratio;
  /** True positives are the accepted defects of a benchmark: nobody has to accept them. */
  acceptedDefects: number;
  costUsd: number | null;
  costPerAcceptedDefectUsd: number | null;
}

function weighted(parts: Array<{ w: number; credit: number }>) {
  const possible = parts.reduce((s, p) => s + p.w, 0);
  const earned = parts.reduce((s, p) => s + p.w * p.credit, 0);
  return { value: possible > 0 ? round(earned / possible) : null, earned: round(earned), possible: round(possible) };
}

/** Requirements flagged critical that at least one check reached a verdict on. */
export function criticalCoverage(requirements: Array<{ id: string; critical: boolean }>, checks: RequirementCheck[]): Ratio {
  const critical = requirements.filter((r) => r.critical);
  const covered = critical.filter((r) => checks.some((c) => c.requirementId === r.id && (c.status === 'pass' || c.status === 'fail')));
  return ratio(covered.length, critical.length);
}

export function benchmarkMetrics(input: BenchmarkInput): BenchmarkMetrics {
  const weights = input.weights ?? DEFAULT_WEIGHTS;
  const partialCredit = Math.min(1, Math.max(0, input.partialCredit ?? 0.5));

  const bySeverity = emptyBySeverity<SeverityDetection>(() => ({ total: 0, full: 0, partial: 0, missed: 0, rate: ratio(0, 0) }));
  for (const d of input.truth) {
    const s = bySeverity[d.severity];
    s.total += 1;
    s[d.detection] += 1;
  }
  for (const sev of RISK_SEVERITIES) bySeverity[sev].rate = ratio(bySeverity[sev].full, bySeverity[sev].total);

  const full = input.truth.filter((d) => d.detection === 'full').length;
  const partial = input.truth.filter((d) => d.detection === 'partial').length;
  const missed = input.truth.filter((d) => d.detection === 'missed').length;

  const credit = (d: TruthDefect, partialValue: number) => (d.detection === 'full' ? 1 : d.detection === 'partial' ? partialValue : 0);
  const riskWeighted = weighted(input.truth.map((d) => ({ w: weightOf(d.severity, weights), credit: credit(d, partialCredit) })));
  const riskWeightedStrict = weighted(input.truth.map((d) => ({ w: weightOf(d.severity, weights), credit: credit(d, 0) })));

  // Precision is judged on unique claims: duplicates, unlisted-but-valid findings and "could not tell" are outside it.
  const judged = input.findings.filter((f) => f.verdict === 'true-positive' || f.verdict === 'false-positive');
  const tp = judged.filter((f) => f.verdict === 'true-positive');
  const fp = judged.filter((f) => f.verdict === 'false-positive');
  const precisionBySeverity = emptyBySeverity<SeverityPrecision>(() => ({ truePositives: 0, falsePositives: 0, precision: ratio(0, 0) }));
  const weightable = judged.filter((f) => f.severity !== undefined);
  for (const f of weightable) precisionBySeverity[f.severity!][f.verdict === 'true-positive' ? 'truePositives' : 'falsePositives'] += 1;
  for (const sev of RISK_SEVERITIES) precisionBySeverity[sev].precision = ratio(precisionBySeverity[sev].truePositives, precisionBySeverity[sev].truePositives + precisionBySeverity[sev].falsePositives);
  const weightedPrecision = weighted(weightable.map((f) => ({ w: weightOf(f.severity!, weights), credit: f.verdict === 'true-positive' ? 1 : 0 })));

  const duplicates = input.findings.filter((f) => f.verdict === 'duplicate').length;
  const unique = input.findings.length - duplicates;

  const passes = input.passes ?? [];
  const wrong = passes.filter((p) => p.truth === 'defective');
  const criticalDefective = passes.filter((p) => p.critical && p.truth === 'defective');

  const cost = input.costUsd ?? null;
  return {
    kind: 'benchmark',
    weights,
    partialCredit,
    detection: { bySeverity, overall: ratio(full, input.truth.length), riskWeighted, riskWeightedStrict },
    precision: { overall: ratio(tp.length, judged.length), weighted: weightedPrecision, bySeverity: precisionBySeverity, unweighted: judged.length - weightable.length },
    falsePositives: fp.length,
    falseNegatives: missed,
    partialDetections: partial,
    findings: {
      total: input.findings.length,
      unique,
      duplicates,
      duplicateRate: ratio(duplicates, input.findings.length),
      validAdditional: input.findings.filter((f) => f.verdict === 'valid-additional').length,
      inconclusive: input.findings.filter((f) => f.verdict === 'inconclusive').length,
    },
    incorrectPass: {
      judged: passes.length,
      incorrect: wrong.length,
      rate: ratio(wrong.length, passes.length),
      criticalJudged: passes.filter((p) => p.critical).length,
      criticalIncorrect: criticalDefective.length,
    },
    criticalCoverage: criticalCoverage(input.requirements ?? [], input.checks ?? []),
    acceptedDefects: tp.length,
    costUsd: cost,
    costPerAcceptedDefectUsd: cost !== null && tp.length > 0 ? round(cost / tp.length, 4) : null,
  };
}
