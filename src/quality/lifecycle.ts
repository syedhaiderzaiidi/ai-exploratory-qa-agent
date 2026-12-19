/**
 * Defect verification lifecycle.
 *
 * Where a finding stands is derived from facts that were stored when they
 * happened (what discovered it, what reproduced it, what a person decided).
 * Discovery attribution and original evidence are never rewritten: the lifecycle
 * adds a state on top, it does not replace anything below it.
 *
 * Two rules shape it:
 *  - A model's confidence is not evidence. Only a reproduction by something other
 *    than the model's own judgement moves a finding towards "verified".
 *  - A verification that merely repeats the assertion the model made proves
 *    nothing about the business outcome, so it does not count as independent.
 */

export type Discovery = 'ai' | 'deterministic' | 'both' | 'assisted' | 'unknown';
export const DISCOVERY_LABEL: Record<Discovery, string> = {
  ai: 'AI exploration',
  deterministic: 'Deterministic check',
  both: 'AI and deterministic',
  assisted: 'AI, after a discrepancy was shown',
  unknown: 'Not recorded',
};

export type LifecycleState =
  /** Raised by the AI; nothing independent has examined it yet. */
  | 'ai-discovered'
  /** Raised by a rule, oracle or verification check; not yet reproduced. */
  | 'deterministically-discovered'
  /** Reproduced in a fresh session and confirmed by a verifier that does not rely on the model. */
  | 'reproduced-verified'
  /** A person has to decide. */
  | 'awaiting-review'
  | 'human-accepted'
  | 'rejected'
  | 'duplicate'
  /** Neither confirmed nor refuted: could not be concluded, or is intermittent. */
  | 'inconclusive';

export const LIFECYCLE_STATES: readonly LifecycleState[] = [
  'ai-discovered',
  'deterministically-discovered',
  'reproduced-verified',
  'awaiting-review',
  'human-accepted',
  'rejected',
  'duplicate',
  'inconclusive',
];

export const LIFECYCLE_LABEL: Record<LifecycleState, string> = {
  'ai-discovered': 'AI-discovered',
  'deterministically-discovered': 'Deterministically discovered',
  'reproduced-verified': 'Reproduced and verified',
  'awaiting-review': 'Awaiting human review',
  'human-accepted': 'Human-accepted',
  rejected: 'Rejected',
  duplicate: 'Duplicate',
  inconclusive: 'Inconclusive',
};

/** Allowed moves. A person may reopen anything; the system never moves a finding out of a human decision. */
const NEXT: Record<LifecycleState, LifecycleState[]> = {
  'ai-discovered': ['reproduced-verified', 'awaiting-review', 'inconclusive', 'duplicate', 'rejected', 'human-accepted'],
  'deterministically-discovered': ['reproduced-verified', 'awaiting-review', 'inconclusive', 'duplicate', 'rejected', 'human-accepted'],
  'reproduced-verified': ['awaiting-review', 'human-accepted', 'rejected', 'duplicate', 'inconclusive'],
  'awaiting-review': ['human-accepted', 'rejected', 'duplicate', 'inconclusive', 'reproduced-verified'],
  'human-accepted': ['awaiting-review', 'rejected', 'duplicate'],
  rejected: ['awaiting-review'],
  duplicate: ['awaiting-review'],
  inconclusive: ['awaiting-review', 'reproduced-verified', 'rejected', 'human-accepted', 'duplicate'],
};

export function canTransition(from: LifecycleState, to: LifecycleState): boolean {
  return from !== to && NEXT[from].includes(to);
}

const HUMAN_ONLY: LifecycleState[] = ['human-accepted', 'rejected'];

/** `actor` is who may cause the move: a person for acceptance and rejection, the system otherwise. */
export function canTransitionBy(from: LifecycleState, to: LifecycleState, actor: 'system' | 'human'): boolean {
  if (!canTransition(from, to)) return false;
  if (actor === 'system' && (HUMAN_ONLY.includes(to) || from === 'human-accepted' || from === 'rejected')) return false;
  return true;
}

/* ---------- verification ---------- */

export type VerificationStatus =
  /** A check built from the requirement, not from the model's assertion, failed again in a fresh session. */
  | 'independently-verified'
  /** The same observation recurred when replayed, but nothing independent has judged it. */
  | 'reproduced'
  /** A second check exists but asserts the same thing the model asserted, or something unrelated to the outcome. */
  | 'repeats-original-assertion'
  | 'weak-assertion'
  | 'not-reproduced'
  | 'unverified'
  | 'inconclusive';

export const VERIFICATION_LABEL: Record<VerificationStatus, string> = {
  'independently-verified': 'Independently verified',
  reproduced: 'Reproduced (not independent)',
  'repeats-original-assertion': 'Repeats the original assertion',
  'weak-assertion': 'Weak assertion',
  'not-reproduced': 'Not reproduced',
  unverified: 'Not verified',
  inconclusive: 'Inconclusive',
};

export interface VerifierResult {
  outcome: 'pass' | 'fail' | 'blocked' | 'inconclusive';
  /** Failed again in a fresh session. */
  reproduced: boolean | null;
  assertion: string;
  expected: string;
  weaknesses: string[];
  /** False for a re-run of the model's own recorded steps. */
  independentSource: boolean;
}

const WEAK = ['visibility-only', 'navigation-only', 'unrelated-assertion'];
const norm = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/[^a-z#]+/g, ' ').trim();

/**
 * Does a verifier establish the business outcome, or only echo the original claim?
 * `original` is what the model asserted; `verifiers` are the other sources' results on the same criterion.
 */
export function assessVerification(original: Array<Pick<VerifierResult, 'assertion' | 'expected'>>, verifiers: VerifierResult[]): { status: VerificationStatus; reason: string } {
  if (verifiers.length === 0) return { status: 'unverified', reason: 'No independent check has examined it.' };
  const failing = verifiers.filter((v) => v.outcome === 'fail');
  if (failing.length === 0) {
    if (verifiers.some((v) => v.outcome === 'pass')) return { status: 'not-reproduced', reason: 'The independent check passed.' };
    return { status: 'inconclusive', reason: 'The independent check could not reach a verdict.' };
  }
  const own = failing.filter((v) => v.independentSource);
  if (own.length === 0) return { status: 'repeats-original-assertion', reason: 'Only a re-run of the model’s own steps failed; it is not an independent source.' };
  const reproducing = own.filter((v) => v.reproduced === true);
  if (reproducing.length === 0) return { status: 'unverified', reason: 'The independent check failed once and was not reproduced in a fresh session.' };
  const strong = reproducing.filter((v) => !v.weaknesses.some((w) => WEAK.includes(w)));
  if (strong.length === 0) return { status: 'weak-assertion', reason: `The independent check asserts something that does not establish the outcome (${reproducing[0]!.weaknesses.join(', ')}).` };
  const echoes = (v: VerifierResult) => original.some((o) => norm(o.assertion) === norm(v.assertion) && norm(o.expected) === norm(v.expected));
  if (strong.every(echoes)) return { status: 'repeats-original-assertion', reason: 'The independent check asserts exactly what the model asserted.' };
  return { status: 'independently-verified', reason: 'A check built from the requirement failed again in a fresh session.' };
}

/* ---------- state ---------- */

export interface Decision {
  action: 'approve' | 'reject' | 'reclassify' | 'duplicate';
  classification?: 'confirmed' | 'suspected' | 'suspected-false-positive' | 'intermittent' | 'automation-failure' | 'not-a-defect';
  note?: string;
  at: string;
  /** When the reviewer opened the item. Review time exists only when this was recorded. */
  openedAt?: string;
  duplicateOf?: string;
}

export interface LifecycleInput {
  discovery: Discovery;
  verification: VerificationStatus;
  /** The producer's own view: reproduced in a fresh session at least once. */
  reproduced: boolean | null;
  /** The producer flagged it as needing a person, or could not conclude. */
  awaitingReview: boolean;
  reviewReason?: string;
  /** The producer could not reach a verdict, or found the failure intermittent. */
  inconclusive?: boolean;
  inconclusiveReason?: string;
  /** Marked a repeat of another finding by the producer (not merely merged). */
  duplicateOf?: string;
  decisions?: Decision[];
}

export interface Derived {
  state: LifecycleState;
  reason: string;
  /** Decision that set the state, when a person did. */
  decision?: Decision;
}

/** The latest decision wins; earlier ones remain in the review log. */
export function deriveState(i: LifecycleInput): Derived {
  const decision = i.decisions?.at(-1);
  if (decision) {
    if (decision.action === 'duplicate') return { state: 'duplicate', reason: `Marked a duplicate${decision.duplicateOf ? ` of ${decision.duplicateOf}` : ''} by a reviewer.`, decision };
    if (decision.action === 'reject') return { state: 'rejected', reason: decision.note || 'Rejected by a reviewer.', decision };
    if (decision.action === 'approve') return { state: 'human-accepted', reason: decision.note || 'Accepted by a reviewer.', decision };
    const c = decision.classification;
    if (c === 'confirmed') return { state: 'human-accepted', reason: decision.note || 'Reclassified as a confirmed defect by a reviewer.', decision };
    if (c === 'not-a-defect' || c === 'suspected-false-positive') return { state: 'rejected', reason: decision.note || 'Reclassified as not a defect by a reviewer.', decision };
    if (c === 'intermittent' || c === 'automation-failure') return { state: 'inconclusive', reason: decision.note || `Reclassified as ${c.replace('-', ' ')} by a reviewer.`, decision };
    return { state: 'awaiting-review', reason: decision.note || 'Reopened by a reviewer.', decision };
  }
  if (i.duplicateOf) return { state: 'duplicate', reason: `Repeats ${i.duplicateOf}.` };
  if (i.inconclusive) return { state: 'inconclusive', reason: i.inconclusiveReason ?? 'No verdict could be reached.' };
  // What the producer flagged for a person (a conflict between sources, no requirement behind it) outranks a passing verification.
  if (i.awaitingReview) return { state: 'awaiting-review', reason: i.reviewReason ?? 'Needs a person’s judgement.' };
  if (i.verification === 'independently-verified') return { state: 'reproduced-verified', reason: 'Reproduced in a fresh session and confirmed by an independent check.' };
  // Reproduced, but only by replaying the same observation: a person decides what it means.
  if (i.verification === 'reproduced' && (i.discovery === 'ai' || i.discovery === 'assisted' || i.discovery === 'unknown'))
    return { state: 'awaiting-review', reason: 'Reproduced by replay. No independent check has confirmed the expected outcome.' };
  if (i.verification === 'repeats-original-assertion' || i.verification === 'weak-assertion')
    return { state: 'awaiting-review', reason: i.reviewReason ?? 'The only second check repeats or does not establish the expected outcome.' };
  if (i.verification === 'reproduced') return { state: 'reproduced-verified', reason: 'Raised by a rule or oracle and reproduced in a fresh session; no model judgement is involved.' };
  if (i.discovery === 'deterministic') return { state: 'deterministically-discovered', reason: 'Raised by a rule or deterministic check; not yet reproduced.' };
  return { state: 'ai-discovered', reason: 'Raised by the AI; nothing independent has examined it.' };
}

/* ---------- history and timing ---------- */

export interface LifecycleEvent {
  /** `null` when the time was not recorded. It is never estimated. */
  at: string | null;
  state: LifecycleState;
  actor: 'system' | 'human';
  note: string;
}

export const MAX_REVIEW_MS = 12 * 3_600_000;

/** Time a reviewer spent, from the moment they opened the item. `null` unless both times were recorded and are plausible. */
export function reviewDurationMs(d: Pick<Decision, 'at' | 'openedAt'>): number | null {
  if (!d.openedAt) return null;
  const ms = Date.parse(d.at) - Date.parse(d.openedAt);
  return Number.isFinite(ms) && ms >= 0 && ms <= MAX_REVIEW_MS ? ms : null;
}

export function averageReviewMs(decisions: Array<Pick<Decision, 'at' | 'openedAt'>>): { averageMs: number | null; timed: number; total: number } {
  const times = decisions.map(reviewDurationMs).filter((x): x is number => x !== null);
  return { averageMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null, timed: times.length, total: decisions.length };
}
