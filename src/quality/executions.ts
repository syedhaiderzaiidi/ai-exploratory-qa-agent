import type { HybridReport } from '../shared/hybrid.ts';
import type { RunReport } from '../shared/schemas.ts';
import type { CoverageSummary } from './coverage.ts';
import type { Evaluation } from './evaluation.ts';
import type { TrustVerdict } from './gates.ts';
import type { LiveMetrics } from './live.ts';
import type { DefectRecord } from './records.ts';
import type { Ratio } from './ratio.ts';

/**
 * One row per execution for history, trends and comparison. Every field is
 * copied or computed from the stored report; where the report does not hold a
 * figure the field is `null` and the dashboard says "Unavailable".
 */

export interface ExecutionSummary {
  key: string;
  kind: 'run' | 'hybrid';
  id: string;
  label: string | null;
  targetUrl: string;
  startedAt: string;
  status: string;
  mode: string | null;
  durationMs: number | null;
  provider: { id: string; label: string; model: string | null; live: boolean };
  agentVersion: string | null;
  appVersion: string | null;
  usage: { costUsd: number | null; inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; calls: number | null; mock: boolean };
  defects: { total: number; accepted: number; awaitingReview: number; rejected: number; duplicates: number; byState: LiveMetrics['findings']['byState'] };
  coveragePct: number | null;
  criticalCoverage: Ratio | null;
  costPerAcceptedDefectUsd: number | null;
  /** Present only when an evaluation against a known defect list covers this execution. */
  evaluation: null | {
    id: string;
    origin: Evaluation['origin'];
    riskWeightedDetection: number | null;
    precision: number | null;
    weightedPrecision: number | null;
    verdict: TrustVerdict['result'];
  };
  trust: TrustVerdict['result'];
}

export function summarizeRun(report: RunReport, records: DefectRecord[], live: LiveMetrics, coverage: CoverageSummary, trust: TrustVerdict, evaluation?: Evaluation): ExecutionSummary {
  const u = report.usage;
  return {
    key: `run:${report.id}`,
    kind: 'run',
    id: report.id,
    label: report.label ?? null,
    targetUrl: report.config.targetUrl,
    startedAt: report.startedAt,
    status: report.status,
    mode: null,
    durationMs: report.durationMs ?? null,
    provider: { id: report.provider.id, label: report.provider.label, model: report.provider.model ?? null, live: report.provider.live },
    agentVersion: report.environment?.app ?? null,
    appVersion: null,
    usage: {
      costUsd: u.mock ? 0 : u.actualCostUsd,
      inputTokens: u.mock ? null : u.inputTokens,
      outputTokens: u.mock ? null : u.outputTokens,
      cacheReadTokens: u.mock ? null : (u.cacheReadTokens ?? null),
      calls: u.mock ? null : u.calls,
      mock: u.mock,
    },
    defects: tally(records, live),
    coveragePct: report.summary.requirementsTotal ? report.summary.coveragePct : null,
    criticalCoverage: coverage.critical.covered,
    costPerAcceptedDefectUsd: live.costPerAcceptedDefectUsd,
    evaluation: evaluation ? evaluationBrief(evaluation) : null,
    trust: trust.result,
  };
}

export function summarizeHybrid(report: HybridReport, records: DefectRecord[], live: LiveMetrics, coverage: CoverageSummary, trust: TrustVerdict, evaluation?: Evaluation, agent?: { model: string | null; provider: string | null; version: string | null }): ExecutionSummary {
  const m = report.metrics;
  const paid = report.sources.some((s) => s.live);
  const tokensKnown = paid || m.inputTokens > 0;
  return {
    key: `hybrid:${report.id}`,
    kind: 'hybrid',
    id: report.id,
    label: report.label ?? null,
    targetUrl: report.targetUrl,
    startedAt: report.createdAt,
    status: report.status,
    mode: report.mode,
    durationMs: m.durationMs || null,
    provider: { id: agent?.provider ?? (paid ? 'anthropic' : 'deterministic'), label: paid ? 'Live model plus Playwright verification' : 'Playwright verification (no AI)', model: agent?.model ?? null, live: paid },
    agentVersion: agent?.version ?? null,
    appVersion: report.appVersion && report.appVersion !== 'unknown' ? report.appVersion : null,
    usage: { costUsd: m.costUsd, inputTokens: tokensKnown ? m.inputTokens : null, outputTokens: tokensKnown ? m.outputTokens : null, cacheReadTokens: null, calls: report.phases.reduce((s, p) => s + p.calls, 0) || null, mock: !paid },
    defects: tally(records, live),
    coveragePct: report.coverage.totals.criteria ? Math.round((report.coverage.totals.combined / report.coverage.totals.criteria) * 1000) / 10 : null,
    criticalCoverage: coverage.critical.covered,
    costPerAcceptedDefectUsd: live.costPerAcceptedDefectUsd,
    evaluation: evaluation ? evaluationBrief(evaluation) : null,
    trust: trust.result,
  };
}

function tally(records: DefectRecord[], live: LiveMetrics): ExecutionSummary['defects'] {
  return {
    total: records.length,
    accepted: live.accepted.defects,
    awaitingReview: live.findings.byState['awaiting-review'],
    rejected: live.findings.byState.rejected,
    duplicates: live.findings.duplicates,
    byState: live.findings.byState,
  };
}

export function evaluationBrief(e: Evaluation): NonNullable<ExecutionSummary['evaluation']> {
  return {
    id: e.id,
    origin: e.origin,
    riskWeightedDetection: e.metrics.detection.riskWeighted.value,
    precision: e.metrics.precision.overall.value,
    weightedPrecision: e.metrics.precision.weighted.value,
    verdict: e.verdict.result,
  };
}

/* ---------- history: sorting, filtering, trends, comparison ---------- */

export type SortKey = 'startedAt' | 'costUsd' | 'durationMs' | 'accepted' | 'coveragePct';

export interface ExecutionFilter {
  text?: string;
  kind?: 'run' | 'hybrid' | 'all';
  provider?: string;
  model?: string;
  status?: string;
  version?: string;
  /** Only executions an evaluation against a known defect list covers. */
  evaluated?: boolean;
  from?: string;
  to?: string;
}

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase();

export function filterExecutions<T extends ExecutionSummary>(list: T[], f: ExecutionFilter): T[] {
  return list.filter((e) => {
    if (f.kind && f.kind !== 'all' && e.kind !== f.kind) return false;
    if (f.provider && e.provider.id !== f.provider) return false;
    if (f.model && (e.provider.model ?? 'none') !== f.model) return false;
    if (f.status && e.status !== f.status) return false;
    if (f.version && (e.appVersion ?? e.agentVersion ?? 'unrecorded') !== f.version) return false;
    if (f.evaluated !== undefined && (e.evaluation !== null) !== f.evaluated) return false;
    if (f.from && e.startedAt < f.from) return false;
    if (f.to && e.startedAt > f.to) return false;
    if (f.text) {
      const hay = [e.label, e.id, e.targetUrl, e.provider.label, e.provider.model, e.appVersion, e.agentVersion].map(norm).join(' ');
      if (!f.text.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

const sortValue: Record<SortKey, (e: ExecutionSummary) => number | string | null> = {
  startedAt: (e) => e.startedAt,
  costUsd: (e) => e.usage.costUsd,
  durationMs: (e) => e.durationMs,
  accepted: (e) => e.defects.accepted,
  coveragePct: (e) => e.coveragePct,
};

/** Executions without the figure sort last in either direction. */
export function sortExecutions<T extends ExecutionSummary>(list: T[], key: SortKey, direction: 'asc' | 'desc'): T[] {
  const get = sortValue[key];
  const sign = direction === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const [x, y] = [get(a), get(b)];
    if (x === null && y === null) return a.startedAt.localeCompare(b.startedAt);
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sign;
  });
}

export interface TrendPoint {
  key: string;
  at: string;
  label: string;
  value: number | null;
}

export type TrendMetric = 'costUsd' | 'durationMs' | 'accepted' | 'costPerAccepted' | 'riskWeightedDetection' | 'precision' | 'coveragePct';

const trendValue: Record<TrendMetric, (e: ExecutionSummary) => number | null> = {
  costUsd: (e) => e.usage.costUsd,
  durationMs: (e) => e.durationMs,
  accepted: (e) => e.defects.accepted,
  costPerAccepted: (e) => e.costPerAcceptedDefectUsd,
  riskWeightedDetection: (e) => e.evaluation?.riskWeightedDetection ?? null,
  precision: (e) => e.evaluation?.weightedPrecision ?? null,
  coveragePct: (e) => e.coveragePct,
};

/** Oldest first. A missing figure is a gap in the series, never a zero. */
export function trend(list: ExecutionSummary[], metric: TrendMetric): TrendPoint[] {
  return [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).map((e) => ({ key: e.key, at: e.startedAt, label: e.label ?? e.id.slice(0, 8), value: trendValue[metric](e) }));
}

export interface Delta {
  metric: string;
  a: number | null;
  b: number | null;
  /** `b − a`, or `null` when either side is unavailable. */
  change: number | null;
}

export function compareExecutions(a: ExecutionSummary, b: ExecutionSummary): Delta[] {
  const d = (metric: string, x: number | null, y: number | null): Delta => ({ metric, a: x, b: y, change: x === null || y === null ? null : Math.round((y - x) * 1e6) / 1e6 });
  return [
    d('Cost (USD)', a.usage.costUsd, b.usage.costUsd),
    d('Duration (ms)', a.durationMs, b.durationMs),
    d('Input tokens', a.usage.inputTokens, b.usage.inputTokens),
    d('Output tokens', a.usage.outputTokens, b.usage.outputTokens),
    d('Defects found', a.defects.total, b.defects.total),
    d('Accepted defects', a.defects.accepted, b.defects.accepted),
    d('Awaiting review', a.defects.awaitingReview, b.defects.awaitingReview),
    d('Requirement coverage (%)', a.coveragePct, b.coveragePct),
    d('Cost per accepted defect (USD)', a.costPerAcceptedDefectUsd, b.costPerAcceptedDefectUsd),
    d('Risk-weighted detection', a.evaluation?.riskWeightedDetection ?? null, b.evaluation?.riskWeightedDetection ?? null),
    d('Weighted precision', a.evaluation?.weightedPrecision ?? null, b.evaluation?.weightedPrecision ?? null),
  ];
}

/** Executions grouped by the version they tested (application version if recorded, else the agent version). */
export function groupByVersion(list: ExecutionSummary[]): Array<{ version: string; executions: ExecutionSummary[]; costUsd: number | null; accepted: number }> {
  const map = new Map<string, ExecutionSummary[]>();
  for (const e of list) {
    const v = e.appVersion ?? (e.agentVersion ? `agent ${e.agentVersion}` : 'Not recorded');
    map.set(v, [...(map.get(v) ?? []), e]);
  }
  return [...map.entries()].map(([version, executions]) => {
    const costs = executions.map((e) => e.usage.costUsd);
    return { version, executions, costUsd: costs.every((c) => c !== null) ? costs.reduce((s: number, c) => s + (c ?? 0), 0) : null, accepted: executions.reduce((s, e) => s + e.defects.accepted, 0) };
  });
}
