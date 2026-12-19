import { averageReviewMs, LIFECYCLE_STATES, reviewDurationMs, type LifecycleState } from './lifecycle.ts';
import { criticalCoverage } from './benchmark.ts';
import type { DefectRecord } from './records.ts';
import { isAccepted } from './records.ts';
import { ratio, round, type Ratio } from './ratio.ts';
import { DEFAULT_WEIGHTS, RISK_SEVERITIES, emptyBySeverity, weightOf, type RiskSeverity, type SeverityWeights } from './severity.ts';

/**
 * Metrics for live exploratory testing of an application with no known defect
 * list. There is deliberately no recall, detection rate, false-negative or
 * missed-defect figure in this type: without ground truth nobody knows what
 * was missed, and a number here would be invented.
 */

export interface LiveInput {
  records: DefectRecord[];
  requirements?: Array<{ id: string; critical: boolean }>;
  checks?: Array<{ requirementId: string; status: 'pass' | 'fail' | 'error' | 'inconclusive' }>;
  costUsd?: number | null;
  weights?: SeverityWeights;
}

export interface LiveMetrics {
  kind: 'live';
  basis: string;
  weights: SeverityWeights;
  findings: {
    /** Times anything was reported: every record, plus repeats merged into one. */
    reports: number;
    unique: number;
    duplicates: number;
    byState: Record<LifecycleState, number>;
    /** Records still standing (not rejected, not duplicate) by severity; `unrated` has no recorded severity. */
    bySeverity: Record<RiskSeverity | 'unrated', number>;
    byDiscovery: Record<string, number>;
  };
  accepted: {
    /** Reproduced and verified, or accepted by a person. */
    defects: number;
    humanAccepted: number;
    verified: number;
    /** Sum of severity weights of accepted defects. A measure of what was found, not of what exists. */
    riskWeightedFindings: number;
    bySeverity: Record<RiskSeverity | 'unrated', number>;
  };
  /** Of the findings a person has decided on, how many they accepted. Findings nobody reviewed are not in it. */
  reviewerAcceptance: Ratio;
  criticalCoverage: Ratio;
  reviewTime: { averageMs: number | null; timed: number; total: number };
  costUsd: number | null;
  /** Cost over defects a person accepted. Unavailable until someone has accepted one. */
  costPerAcceptedDefectUsd: number | null;
  /** Cost over defects reproduced and verified or accepted. */
  costPerVerifiedDefectUsd: number | null;
}

export const LIVE_BASIS =
  'Live exploratory testing: no known defect list exists for this application, so detection rate, recall and missed defects are not calculated. Figures describe what was found, not what exists.';

export function liveMetrics(input: LiveInput): LiveMetrics {
  const weights = input.weights ?? DEFAULT_WEIGHTS;
  const { records } = input;
  const byState = Object.fromEntries(LIFECYCLE_STATES.map((s) => [s, 0])) as Record<LifecycleState, number>;
  const standing = emptyBySeverityWithUnrated();
  const acceptedBy = emptyBySeverityWithUnrated();
  const byDiscovery: Record<string, number> = {};
  for (const r of records) {
    byState[r.state] += 1;
    byDiscovery[r.discovery] = (byDiscovery[r.discovery] ?? 0) + 1;
    if (r.state !== 'rejected' && r.state !== 'duplicate') standing[r.severity ?? 'unrated'] += 1;
  }
  const accepted = records.filter(isAccepted);
  for (const r of accepted) acceptedBy[r.severity ?? 'unrated'] += 1;

  const reports = records.reduce((s, r) => s + Math.max(1, r.occurrences), 0);
  const unique = records.filter((r) => r.state !== 'duplicate').length;
  const humanAccepted = accepted.filter((r) => r.state === 'human-accepted').length;
  const verified = accepted.filter((r) => r.state === 'reproduced-verified').length;
  const decided = records.filter((r) => r.decisions.length > 0);
  const accepts = decided.filter((r) => r.state === 'human-accepted').length;
  const rejects = decided.filter((r) => r.state === 'rejected').length;
  const cost = input.costUsd ?? null;

  return {
    kind: 'live',
    basis: LIVE_BASIS,
    weights,
    findings: { reports, unique, duplicates: reports - unique, byState, bySeverity: standing, byDiscovery },
    accepted: {
      defects: accepted.length,
      humanAccepted,
      verified,
      riskWeightedFindings: round(RISK_SEVERITIES.reduce((s, sev) => s + acceptedBy[sev] * weightOf(sev, weights), 0), 2),
      bySeverity: acceptedBy,
    },
    reviewerAcceptance: ratio(accepts, accepts + rejects),
    criticalCoverage: criticalCoverage(input.requirements ?? [], input.checks ?? []),
    reviewTime: averageReviewMs(decided.flatMap((r) => r.decisions.slice(-1))),
    costUsd: cost,
    costPerAcceptedDefectUsd: cost !== null && humanAccepted > 0 ? round(cost / humanAccepted, 4) : null,
    costPerVerifiedDefectUsd: cost !== null && accepted.length > 0 ? round(cost / accepted.length, 4) : null,
  };
}

function emptyBySeverityWithUnrated(): Record<RiskSeverity | 'unrated', number> {
  return { ...emptyBySeverity(() => 0), unrated: 0 };
}

export { reviewDurationMs };
