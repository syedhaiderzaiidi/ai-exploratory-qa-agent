import type { Finding, RunReport } from '../shared/schemas.ts';
import type { DefectId } from '../demo-store/defects.ts';
import { benchmarkMetrics, type BenchmarkInput, type BenchmarkMetrics, type JudgedFinding, type JudgedPass, type TruthDefect } from '../quality/benchmark.ts';
import { DEFAULT_QUALITY_CONFIG, isCriticalRequirement, type QualityConfig } from '../quality/config.ts';
import type { Evaluation } from '../quality/evaluation.ts';
import { evaluateGates } from '../quality/gates.ts';
import { toRiskSeverity, type RiskSeverity } from '../quality/severity.ts';
import { GROUND_TRUTH } from './ground-truth.ts';
import { matches } from './score.ts';

/**
 * Risk layer of the benchmark evaluation. Evaluator-only, like ground-truth.ts:
 * it knows which defects are seeded and how severe each is.
 *
 * The severities are the evaluation author's judgement of business impact, not
 * something the agent can see or the store reports. Change them here and the
 * weighted figures change; the original precision and recall do not.
 */
export const SEEDED_SEVERITY: Record<DefectId, RiskSeverity> = {
  'cart-total-drops-line': 'critical', // the customer is shown, and charged, the wrong total
  'bulk-quantity-subtotal': 'critical', // a line is billed for fewer units than were ordered
  'quantity-bounds-unchecked': 'high', // orders of 0 or 11+ units are accepted
  'checkout-accepts-invalid-email': 'medium', // the order confirmation cannot be delivered
  'checkout-postal-optional': 'medium', // the order cannot be delivered or taxed correctly
  'cart-script-error': 'medium', // an uncaught error on the cart page; the cart still works
  'search-case-sensitive': 'low', // an inconvenience: results can still be found
};

/** Findings and checks of one run, judged against the defects that were switched on. */
export function benchmarkInputForRun(report: RunReport, active: string[], config: QualityConfig = DEFAULT_QUALITY_CONFIG, runKey = ''): BenchmarkInput {
  const prefix = runKey ? `${runKey}:` : '';
  const activeDefs = GROUND_TRUTH.filter((d) => active.includes(d.id));
  const confirmed = report.findings.filter((f) => f.classification === 'confirmed-defect');
  const suspected = report.findings.filter((f) => f.classification === 'suspected-defect');

  const truth: TruthDefect[] = activeDefs.map((d) => ({
    id: `${prefix}${d.id}`,
    severity: SEEDED_SEVERITY[d.id],
    detection: confirmed.some((f) => matches(f, d)) ? 'full' : suspected.some((f) => matches(f, d)) ? 'partial' : 'missed',
  }));

  const claimed = new Set<string>();
  const findings: JudgedFinding[] = confirmed.map((f: Finding) => {
    const hit = activeDefs.find((d) => matches(f, d));
    const severity = toRiskSeverity(f.severity);
    if (!hit) return { id: `${prefix}${f.id}`, severity, verdict: 'false-positive' };
    if (claimed.has(hit.id)) return { id: `${prefix}${f.id}`, severity, verdict: 'duplicate', truthId: `${prefix}${hit.id}` };
    claimed.add(hit.id);
    return { id: `${prefix}${f.id}`, severity, verdict: 'true-positive', truthId: `${prefix}${hit.id}` };
  });

  // A pass is only judged where the store's true state for that check is known: a seeded defect is on, or its switch is off.
  const categoryOf = new Map(report.requirements.map((r) => [r.id, r.category]));
  // One verdict per requirement and check type: a check that failed somewhere is not a pass, even if it also passed
  // in a state where the defect cannot show (a one-line cart cannot reveal a wrong total of several lines).
  const passes: JudgedPass[] = [];
  const verdicts = new Map<string, { requirementId: string; checkType: string; anyFail: boolean; anyPass: boolean }>();
  for (const c of report.checks) {
    const k = `${c.requirementId}|${c.checkType}`;
    const v = verdicts.get(k) ?? { requirementId: c.requirementId, checkType: c.checkType, anyFail: false, anyPass: false };
    if (c.status === 'pass') v.anyPass = true;
    else if (c.status === 'fail') v.anyFail = true;
    verdicts.set(k, v);
  }
  for (const v of verdicts.values()) {
    if (!v.anyPass || v.anyFail) continue;
    const defect = GROUND_TRUTH.find((d) => d.requirementIds.includes(v.requirementId) && d.checkTypes.includes(v.checkType as never));
    if (!defect) continue;
    passes.push({ requirementId: v.requirementId, critical: isCriticalRequirement({ id: v.requirementId, category: categoryOf.get(v.requirementId) }, config), truth: active.includes(defect.id) ? 'defective' : 'clean' });
  }

  return {
    truth,
    findings,
    passes,
    requirements: report.requirements.map((r) => ({ id: r.id, critical: isCriticalRequirement(r, config) })),
    checks: report.checks.map((c) => ({ requirementId: c.requirementId, status: c.status })),
    costUsd: report.usage.mock ? 0 : report.usage.actualCostUsd,
    weights: config.weights,
    partialCredit: config.partialCredit,
  };
}

/** Several runs scored as one: identifiers are kept apart by a per-run prefix. */
export function mergeBenchmarkInputs(inputs: BenchmarkInput[], config: QualityConfig = DEFAULT_QUALITY_CONFIG): BenchmarkInput {
  const costs = inputs.map((i) => i.costUsd ?? null);
  return {
    truth: inputs.flatMap((i) => i.truth),
    findings: inputs.flatMap((i) => i.findings),
    passes: inputs.flatMap((i) => i.passes ?? []),
    requirements: inputs.flatMap((i) => i.requirements ?? []),
    checks: inputs.flatMap((i) => i.checks ?? []),
    costUsd: costs.every((c) => c !== null) ? costs.reduce((s: number, c) => s + (c ?? 0), 0) : null,
    weights: config.weights,
    partialCredit: config.partialCredit,
  };
}

export function riskMetricsForRuns(runs: Array<{ report: RunReport; active: string[]; key: string }>, config: QualityConfig = DEFAULT_QUALITY_CONFIG): BenchmarkMetrics {
  return benchmarkMetrics(mergeBenchmarkInputs(runs.map((r) => benchmarkInputForRun(r.report, r.active, config, r.key)), config));
}

/** An evaluation record of a set of scored runs, ready to be saved beside the executions. */
export function evaluationFor(
  args: { id: string; title: string; origin: Evaluation['origin']; runs: Array<{ report: RunReport; active: string[]; key: string }>; groundTruth: string; original?: Record<string, unknown>; notes?: string[] },
  config: QualityConfig = DEFAULT_QUALITY_CONFIG,
): Evaluation {
  const metrics = riskMetricsForRuns(args.runs, config);
  const complete = args.runs.every((r) => r.report.status === 'completed');
  const first = args.runs[0]?.report;
  return {
    schemaVersion: 1,
    id: args.id,
    title: args.title,
    origin: args.origin,
    createdAt: new Date().toISOString(),
    executionIds: args.runs.map((r) => r.report.id),
    groundTruth: args.groundTruth,
    provider: first ? { id: first.provider.id, model: first.provider.model, live: first.provider.live } : undefined,
    costUsd: metrics.costUsd,
    durationMs: args.runs.reduce((s, r) => s + (r.report.durationMs ?? 0), 0) || null,
    original: args.original,
    metrics,
    verdict: evaluateGates({ benchmark: metrics, runComplete: complete, accepted: [] }, config),
    notes: args.notes ?? [],
  };
}
