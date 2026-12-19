import type { ExecutionAssessment } from './assess.ts';
import { GATE_RESULT_LABEL } from './gates.ts';
import { percent } from './ratio.ts';

/**
 * A short factual account of one execution for people who will not read the
 * defect list. Every sentence is built from stored figures; a figure that is
 * not available is left out, not rounded to zero.
 */

export interface ExecutiveSummary {
  headline: string;
  points: string[];
  /** What the figures cannot tell the reader. */
  caveats: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function executiveSummary(a: ExecutionAssessment): ExecutiveSummary {
  const s = a.summary;
  const l = a.live;
  const byState = l.findings.byState;
  const open = byState['awaiting-review'] + byState['ai-discovered'] + byState['deterministically-discovered'];
  const critical = l.findings.bySeverity.critical;
  const points: string[] = [];

  points.push(
    s.kind === 'hybrid'
      ? `This ${s.mode ?? 'hybrid'} execution combined AI exploration with independent Playwright verification.`
      : s.provider.live
        ? `A live model (${s.provider.model ?? s.provider.label}) explored the application.`
        : 'No model was involved: a rule-based harness ran the checks.',
  );
  points.push(`${plural(l.findings.unique, 'distinct finding')} recorded${l.findings.duplicates ? `, with ${plural(l.findings.duplicates, 'repeat')} merged or marked duplicate` : ''}.`);
  const accepted = l.accepted;
  points.push(
    accepted.defects
      ? `${plural(accepted.defects, 'defect')} reproduced and independently verified or accepted by a person (${accepted.verified} verified, ${accepted.humanAccepted} accepted); risk-weighted score ${accepted.riskWeightedFindings}.`
      : 'No defect has yet been verified independently or accepted by a person.',
  );
  if (open) points.push(`${plural(open, 'finding')} still need a decision or an independent check.`);
  if (critical) points.push(`${plural(critical, 'critical finding')} stand${critical === 1 ? 's' : ''} (not rejected, not duplicate); read ${critical === 1 ? 'it' : 'them'} first.`);
  if (a.coverage.total) {
    const c = a.coverage;
    points.push(`${c.byStatus.passed + c.byStatus.failed} of ${c.total} requirements reached a verdict; ${c.byStatus.untested} untested${c.critical.total ? `; critical workflows ${percent(c.critical.covered)} covered` : ''}.`);
  }
  if (s.usage.costUsd !== null) {
    points.push(s.usage.mock ? 'No paid inference was used.' : `Cost $${s.usage.costUsd.toFixed(2)}${l.costPerAcceptedDefectUsd !== null ? `, $${l.costPerAcceptedDefectUsd.toFixed(2)} per defect a person accepted` : ''}.`);
  }

  const caveats: string[] = [];
  if (a.basis === 'live') caveats.push('No known defect list exists for this application, so detection rate and missed defects are not measured.');
  else if (a.evaluation) caveats.push(`Benchmark figures come from "${a.evaluation.title}" (${a.evaluation.origin === 'offline-replay' ? 'an offline replay of stored results; it adds no discoveries' : 'a benchmark run'}).`);
  caveats.push(`Trust verdict: ${GATE_RESULT_LABEL[a.trust.result]}. It describes the agent’s reliability, not whether the application can be released.`);
  if (l.reviewTime.total && l.reviewTime.timed < l.reviewTime.total) caveats.push(`Review time was recorded for ${l.reviewTime.timed} of ${l.reviewTime.total} reviewed findings.`);

  const verdict = a.trust.result === 'failed' ? ' The agent failed at least one trust gate.' : '';
  return {
    headline: `${s.label ?? s.id.slice(0, 8)}: ${plural(accepted.defects, 'accepted defect')}, ${plural(open, 'open finding')}.${verdict}`,
    points,
    caveats,
  };
}
