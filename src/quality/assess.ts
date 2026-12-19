import type { HybridReport } from '../shared/hybrid.ts';
import type { RunReport } from '../shared/schemas.ts';
import type { BenchmarkMetrics } from './benchmark.ts';
import { DEFAULT_QUALITY_CONFIG, type QualityConfig } from './config.ts';
import { coverageFromHybrid, coverageFromRun, type CoverageSummary } from './coverage.ts';
import type { Evaluation } from './evaluation.ts';
import { summarizeHybrid, summarizeRun, type ExecutionSummary } from './executions.ts';
import { evaluateGates, type TrustVerdict } from './gates.ts';
import type { Decision } from './lifecycle.ts';
import { liveMetrics, type LiveMetrics } from './live.ts';
import { isAccepted, recordsFromHybrid, recordsFromRun, type DefectRecord } from './records.ts';

/** Everything the dashboard and the reports need to know about one execution, computed once. */

export interface AssessContext {
  config?: QualityConfig;
  /** Review decisions by defect or finding id. */
  decisions?: Record<string, Decision[]>;
  /** An evaluation against a known defect list that covers this execution, if there is one. */
  evaluation?: Evaluation;
  browserOf?: (executionId: string) => string | undefined;
  agent?: { model: string | null; provider: string | null; version: string | null };
}

export interface PhaseUsage {
  name: string;
  calls: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  costUsd: number | null;
  durationMs: number | null;
}

function phasesOf(kind: 'run' | 'hybrid', report: RunReport | HybridReport): PhaseUsage[] | null {
  if (kind === 'hybrid') {
    const h = report as HybridReport;
    return h.phases.length ? h.phases.map((p) => ({ name: p.name, calls: p.calls, inputTokens: p.inputTokens, outputTokens: p.outputTokens, cacheReadTokens: null, costUsd: p.costUsd, durationMs: p.durationMs })) : null;
  }
  const byPhase = (report as RunReport).usage.byPhase;
  if (!byPhase || !Object.keys(byPhase).length) return null;
  return Object.entries(byPhase).map(([name, p]) => ({ name, calls: p.calls, inputTokens: p.inputTokens, outputTokens: p.outputTokens, cacheReadTokens: p.cacheReadTokens, costUsd: p.costUsd, durationMs: null }));
}

export interface ExecutionAssessment {
  summary: ExecutionSummary;
  records: DefectRecord[];
  /** What kind of figures follow: with a known defect list (`benchmark`) or without (`live`). */
  basis: 'benchmark' | 'live';
  live: LiveMetrics;
  benchmark: BenchmarkMetrics | null;
  evaluation: Pick<Evaluation, 'id' | 'title' | 'origin' | 'groundTruth' | 'notes' | 'original'> | null;
  coverage: CoverageSummary;
  trust: TrustVerdict;
  /** Where time and money went, when the execution recorded it. */
  phases: PhaseUsage[] | null;
  config: Pick<QualityConfig, 'weights' | 'criticalCategories' | 'criticalRequirementIds'>;
}

function finish(
  kind: 'run' | 'hybrid',
  report: RunReport | HybridReport,
  records: DefectRecord[],
  coverage: CoverageSummary,
  costUsd: number | null,
  complete: boolean,
  ctx: AssessContext,
): ExecutionAssessment {
  const config = ctx.config ?? DEFAULT_QUALITY_CONFIG;
  const live = liveMetrics({
    records,
    costUsd,
    weights: config.weights,
    requirements: coverage.rows.map((r) => ({ id: r.id, critical: r.critical })),
    checks: kind === 'run' ? (report as RunReport).checks.map((c) => ({ requirementId: c.requirementId, status: c.status })) : coverage.rows.filter((r) => r.status === 'passed' || r.status === 'failed').map((r) => ({ requirementId: r.id, status: r.status === 'passed' ? ('pass' as const) : ('fail' as const) })),
  });
  const benchmark = ctx.evaluation?.metrics ?? null;
  const trust = evaluateGates({ benchmark, runComplete: complete, accepted: records.filter(isAccepted).map((r) => ({ id: r.id, reproducible: r.reproducibleEvidence })) }, config);
  const summary =
    kind === 'run'
      ? summarizeRun(report as RunReport, records, live, coverage, trust, ctx.evaluation)
      : summarizeHybrid(report as HybridReport, records, live, coverage, trust, ctx.evaluation, ctx.agent);
  return {
    summary,
    records,
    basis: benchmark ? 'benchmark' : 'live',
    live,
    benchmark,
    evaluation: ctx.evaluation ? { id: ctx.evaluation.id, title: ctx.evaluation.title, origin: ctx.evaluation.origin, groundTruth: ctx.evaluation.groundTruth, notes: ctx.evaluation.notes, original: ctx.evaluation.original } : null,
    coverage,
    trust,
    phases: phasesOf(kind, report),
    config: { weights: config.weights, criticalCategories: config.criticalCategories, criticalRequirementIds: config.criticalRequirementIds },
  };
}

export function assessRun(report: RunReport, ctx: AssessContext = {}): ExecutionAssessment {
  const config = ctx.config ?? DEFAULT_QUALITY_CONFIG;
  const records = recordsFromRun(report, ctx.decisions);
  return finish('run', report, records, coverageFromRun(report, config), report.usage.mock ? 0 : report.usage.actualCostUsd, report.status === 'completed', ctx);
}

export function assessHybrid(report: HybridReport, ctx: AssessContext = {}): ExecutionAssessment {
  const config = ctx.config ?? DEFAULT_QUALITY_CONFIG;
  const records = recordsFromHybrid(report, ctx.decisions, { browserOf: ctx.browserOf });
  return finish('hybrid', report, records, coverageFromHybrid(report, config), report.metrics.costUsd, report.status === 'completed', ctx);
}
