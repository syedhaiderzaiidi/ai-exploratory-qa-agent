import type { Finding, RunReport } from '../shared/schemas.ts';
import { GROUND_TRUTH, type SeededDefect } from './ground-truth.ts';

export interface RunScore {
  activeDefects: string[];
  truePositives: string[];
  falseNegatives: string[];
  /** Confirmed findings that match no active seeded defect. */
  falsePositives: Array<{ id: string; requirementId?: string; checkType?: string; actual: string }>;
  suspectedMatchingDefects: number;
  suspectedUnmatched: number;
  precision: number | null;
  recall: number | null;
  /** Reproduced failing-check findings / all failing-check findings. */
  reproductionRate: number | null;
  coveragePct: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  actualCostUsd: number;
  status: RunReport['status'];
}

export function matches(f: Finding, d: SeededDefect): boolean {
  return !!f.requirementId && d.requirementIds.includes(f.requirementId) && !!f.checkType && d.checkTypes.includes(f.checkType);
}

export function scoreRun(report: RunReport, active: string[]): RunScore {
  const activeDefs = GROUND_TRUTH.filter((d) => active.includes(d.id));
  const confirmed = report.findings.filter((f) => f.classification === 'confirmed-defect');
  const suspected = report.findings.filter((f) => f.classification === 'suspected-defect');
  const tp = activeDefs.filter((d) => confirmed.some((f) => matches(f, d)));
  const fn = activeDefs.filter((d) => !tp.includes(d));
  // Deduplicate by underlying defect: several findings for one defect count once;
  // a finding is a false positive only if it matches no active defect.
  const fp = confirmed.filter((f) => !activeDefs.some((d) => matches(f, d)));
  const fromChecks = report.findings.filter((f) => f.checkType && (f.classification === 'confirmed-defect' || f.classification === 'suspected-defect') && f.verificationStatus !== 'not-attempted');
  const precisionDen = tp.length + fp.length;
  const recallDen = tp.length + fn.length;
  return {
    activeDefects: activeDefs.map((d) => d.id),
    truePositives: tp.map((d) => d.id),
    falseNegatives: fn.map((d) => d.id),
    falsePositives: fp.map((f) => ({ id: f.id, requirementId: f.requirementId, checkType: f.checkType, actual: f.actualResult })),
    suspectedMatchingDefects: suspected.filter((f) => activeDefs.some((d) => matches(f, d))).length,
    suspectedUnmatched: suspected.filter((f) => !activeDefs.some((d) => matches(f, d))).length,
    precision: precisionDen ? tp.length / precisionDen : null,
    recall: recallDen ? tp.length / recallDen : null,
    reproductionRate: fromChecks.length ? fromChecks.filter((f) => f.verificationStatus === 'reproduced').length / fromChecks.length : null,
    coveragePct: report.summary.coveragePct,
    durationMs: report.durationMs ?? 0,
    inputTokens: report.usage.inputTokens,
    outputTokens: report.usage.outputTokens,
    actualCostUsd: report.usage.actualCostUsd,
    status: report.status,
  };
}

export function fmtMetric(v: number | null, pct = true): string {
  if (v === null) return 'N/A';
  return pct ? `${(v * 100).toFixed(1)}%` : v.toFixed(3);
}
