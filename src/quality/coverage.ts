import type { HybridReport } from '../shared/hybrid.ts';
import type { RunReport } from '../shared/schemas.ts';
import { DEFAULT_QUALITY_CONFIG, isCriticalRequirement, type QualityConfig } from './config.ts';
import { ratio, round, type Ratio } from './ratio.ts';

/**
 * Requirement coverage, from stored execution data only. A requirement nobody
 * checked is "untested", never "passed".
 */

export const COVERAGE_STATUSES = ['passed', 'failed', 'blocked', 'inconclusive', 'partial', 'untested'] as const;
export type CoverageName = (typeof COVERAGE_STATUSES)[number];

export const COVERAGE_LABEL: Record<CoverageName, string> = {
  passed: 'Passed',
  failed: 'Failed',
  blocked: 'Blocked',
  inconclusive: 'Inconclusive',
  partial: 'Partly tested',
  untested: 'Untested',
};

export interface RequirementCoverage {
  id: string;
  text: string;
  category: string;
  critical: boolean;
  status: CoverageName;
  /** Checks that reached a verdict. */
  checks: number;
  /** Checks whose evidence is strong (where the execution rates it). */
  strongChecks: number | null;
  /** A check built independently of the model confirms the result. `null` when the execution has no such source. */
  independentlyVerified: boolean | null;
  /** What is missing for this result to be trusted, in a sentence. `null` when nothing is. */
  gap: string | null;
  /** Requirement weight × how little is known. Higher means look here first. */
  priority: number;
  priorityReason: string;
}

export interface CoverageSummary {
  total: number;
  byStatus: Record<CoverageName, number>;
  critical: { total: number; byStatus: Record<CoverageName, number>; covered: Ratio };
  rows: RequirementCoverage[];
  /** Results that stand without independent or strong evidence. */
  missingEvidence: RequirementCoverage[];
  /** Highest risk first; rows with nothing to improve are left out. */
  priorities: RequirementCoverage[];
}

/** How much of a requirement's weight is still unprotected, by status. Fixed and shown in the dashboard. */
export const GAP_FACTOR: Record<CoverageName, number> = { untested: 1, blocked: 0.8, inconclusive: 0.7, partial: 0.5, failed: 0.4, passed: 0 };

const empty = (): Record<CoverageName, number> => ({ passed: 0, failed: 0, blocked: 0, inconclusive: 0, partial: 0, untested: 0 });

interface Input {
  id: string;
  text: string;
  category: string;
  status: CoverageName;
  checks: number;
  strongChecks: number | null;
  independentlyVerified: boolean | null;
}

function finish(inputs: Input[], config: QualityConfig): CoverageSummary {
  const rows: RequirementCoverage[] = inputs.map((i) => {
    const critical = isCriticalRequirement({ id: i.id, category: i.category }, config);
    const weight = critical ? config.weights.critical : config.weights.medium;
    let gap: string | null = null;
    if (i.status === 'untested') gap = 'No check was run.';
    else if (i.status === 'blocked') gap = 'Every attempt was blocked.';
    else if (i.status === 'inconclusive') gap = 'The checks could not reach a verdict.';
    else if (i.status === 'partial') gap = 'Some acceptance criteria were never exercised.';
    else if (i.status === 'failed' && i.independentlyVerified === false) gap = 'The failure has no independent verification.';
    else if (i.status === 'passed' && i.independentlyVerified === false) gap = 'The pass rests on the model’s own check; no independent check ran.';
    else if (i.status === 'passed' && i.strongChecks === 0) gap = 'Only weak checks support the pass.';
    const factor = gap && i.status === 'passed' ? 0.3 : GAP_FACTOR[i.status];
    const priority = round(weight * (gap && i.status === 'failed' ? 0.4 : factor), 2);
    return {
      ...i,
      critical,
      gap,
      priority,
      priorityReason: priority === 0 ? 'Nothing outstanding.' : `${critical ? 'Critical workflow' : 'Requirement'} (weight ${weight}) · ${gap ?? COVERAGE_LABEL[i.status]}`,
    };
  });
  const byStatus = empty();
  const criticalByStatus = empty();
  for (const r of rows) {
    byStatus[r.status] += 1;
    if (r.critical) criticalByStatus[r.status] += 1;
  }
  const criticalTotal = rows.filter((r) => r.critical).length;
  return {
    total: rows.length,
    byStatus,
    critical: { total: criticalTotal, byStatus: criticalByStatus, covered: ratio(criticalByStatus.passed + criticalByStatus.failed, criticalTotal) },
    rows,
    missingEvidence: rows.filter((r) => r.gap && (r.status === 'passed' || r.status === 'failed')),
    priorities: rows.filter((r) => r.priority > 0).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)),
  };
}

export function coverageFromRun(report: RunReport, config: QualityConfig = DEFAULT_QUALITY_CONFIG): CoverageSummary {
  const inputs: Input[] = report.requirements.map((r) => {
    const checks = report.checks.filter((c) => c.requirementId === r.id);
    const concluded = checks.filter((c) => c.status === 'pass' || c.status === 'fail');
    const blockedScenario = report.scenarios.some((s) => s.status === 'blocked' && s.requirementIds.includes(r.id));
    let status: CoverageName = 'untested';
    if (checks.some((c) => c.status === 'fail')) status = 'failed';
    else if (concluded.length) status = 'passed';
    else if (checks.some((c) => c.status === 'inconclusive')) status = 'inconclusive';
    else if (checks.some((c) => c.status === 'error') || blockedScenario) status = 'blocked';
    const rated = concluded.filter((c) => c.strength);
    return { id: r.id, text: r.text, category: r.category, status, checks: concluded.length, strongChecks: rated.length ? rated.filter((c) => c.strength === 'strong' || c.strength === 'moderate').length : null, independentlyVerified: null };
  });
  return finish(inputs, config);
}

export function coverageFromHybrid(report: HybridReport, config: QualityConfig = DEFAULT_QUALITY_CONFIG): CoverageSummary {
  const inputs: Input[] = report.requirements.map((r) => {
    const rows = report.coverage.rows.filter((c) => c.requirementId === r.id);
    const results = [...report.results.ai, ...report.results.deterministic].filter((x) => x.requirementId === r.id && (x.outcome === 'pass' || x.outcome === 'fail'));
    const is = (s: string) => rows.some((x) => x.combined === s);
    let status: CoverageName = 'untested';
    if (is('failed')) status = 'failed';
    else if (rows.length && rows.every((x) => x.combined === 'passed')) status = 'passed';
    else if (is('passed') || is('partially-tested')) status = 'partial';
    else if (is('blocked')) status = 'blocked';
    else if (is('inconclusive')) status = 'inconclusive';
    const attempted = rows.length > 0 && status !== 'untested';
    return {
      id: r.id,
      text: r.text,
      category: r.category,
      status,
      checks: results.length,
      strongChecks: null,
      independentlyVerified: attempted ? rows.filter((x) => x.combined === 'passed' || x.combined === 'failed').every((x) => x.independentlyVerified) : null,
    };
  });
  return finish(inputs, config);
}
