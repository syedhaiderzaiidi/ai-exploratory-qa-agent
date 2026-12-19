import type { Comparison, Defect, HybridReport, RegressionCandidate, Review } from '../../shared/hybrid.ts';

/**
 * What a person decided after the execution, laid over the original records
 * without changing them. Nothing in a run waits for any of this.
 */

export type ReviewedDefect = Omit<Defect, 'status'> & { status: Defect['status'] | 'not-a-defect'; review?: Review };
export type ReviewedCandidate = RegressionCandidate & { approval: 'pending' | 'approved' | 'rejected' };

export interface QueueEntry {
  target: 'defect' | 'comparison';
  id: string;
  title: string;
  reason: string;
}

const latest = (reviews: Review[], target: Review['target'], id: string) => reviews.filter((r) => r.target === target && r.id === id).at(-1);

export function reviewedDefects(report: HybridReport, reviews: Review[]): ReviewedDefect[] {
  return report.defects.map((d) => {
    const review = latest(reviews, 'defect', d.id);
    if (!review) return d;
    const status =
      review.action === 'reject' || review.action === 'duplicate'
        ? 'not-a-defect'
        : review.action === 'reclassify' && review.classification
          ? review.classification
          : d.status === 'confirmed-by-reinvestigation'
            ? d.status
            : 'confirmed';
    return { ...d, status, awaitingReview: false, review };
  });
}

export function reviewedCandidates(report: HybridReport, reviews: Review[]): ReviewedCandidate[] {
  return report.candidates.map((c) => {
    const action = latest(reviews, 'candidate', c.id)?.action;
    return { ...c, approval: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'pending' };
  });
}

const needsEyes = (c: Comparison) => ['potential-false-negative', 'potential-false-positive', 'unresolved', 'different-failures', 'non-equivalent'].includes(c.category);

/** Everything still waiting for a person, after the run. */
export function reviewQueue(report: HybridReport, reviews: Review[]): QueueEntry[] {
  const defects = reviewedDefects(report, reviews);
  const out: QueueEntry[] = defects
    .filter((d) => d.awaitingReview)
    .map((d) => ({ target: 'defect', id: d.id, title: d.title, reason: d.reviewReason ?? 'Needs a person’s judgement.' }));
  const covered = new Set(defects.flatMap((d) => d.resultIds));
  const settled = new Set(report.investigations.filter((i) => i.status === 'resolved').map((i) => i.comparisonKey));
  for (const c of report.comparisons.filter(needsEyes)) {
    if (settled.has(c.key) || latest(reviews, 'comparison', c.key)) continue;
    if ([...c.ai.resultIds, ...c.deterministic.resultIds].some((id) => covered.has(id))) continue;
    const investigation = report.investigations.filter((i) => i.comparisonKey === c.key).at(-1);
    out.push({ target: 'comparison', id: c.key, title: `${c.requirementId}: ${c.category.replace(/-/g, ' ')}`, reason: investigation?.reason || c.reasons[0] || 'The two sources do not agree.' });
  }
  return out;
}
