import { describe, expect, it } from 'vitest';
import {
  LIFECYCLE_STATES,
  assessVerification,
  averageReviewMs,
  canTransition,
  canTransitionBy,
  deriveState,
  reviewDurationMs,
  type Decision,
  type LifecycleInput,
  type VerifierResult,
} from '../../../src/quality/lifecycle.ts';

const base: LifecycleInput = { discovery: 'ai', verification: 'unverified', reproduced: null, awaitingReview: false };
const verifier = (over: Partial<VerifierResult> = {}): VerifierResult => ({
  outcome: 'fail',
  reproduced: true,
  assertion: 'Every line subtotal equals unit price times quantity',
  expected: 'Line subtotal equals unit price × quantity',
  weaknesses: [],
  independentSource: true,
  ...over,
});
const decision = (over: Partial<Decision>): Decision => ({ action: 'approve', at: '2026-12-01T10:05:00.000Z', ...over });

describe('lifecycle state', () => {
  it('keeps independently discovered AI findings and deterministic findings apart', () => {
    expect(deriveState({ ...base, discovery: 'ai' }).state).toBe('ai-discovered');
    expect(deriveState({ ...base, discovery: 'deterministic' }).state).toBe('deterministically-discovered');
  });

  it('never treats AI confidence or an AI-only replay as proof', () => {
    // The producer may be certain; certainty is not an input to the state.
    const sure = deriveState({ ...base, reproduced: true, verification: 'reproduced' });
    expect(sure.state).toBe('awaiting-review');
    expect(sure.reason).toMatch(/replay/i);
    expect(deriveState({ ...base, reproduced: true }).state).not.toBe('reproduced-verified');
  });

  it('reaches reproduced-and-verified only through an independent check', () => {
    expect(deriveState({ ...base, discovery: 'both', verification: 'independently-verified', reproduced: true }).state).toBe('reproduced-verified');
    // A rule or oracle that reproduces needs no model judgement.
    expect(deriveState({ ...base, discovery: 'deterministic', verification: 'reproduced', reproduced: true }).state).toBe('reproduced-verified');
  });

  it('lets a producer’s request for review outrank a passing verification', () => {
    const d = deriveState({ ...base, discovery: 'both', verification: 'independently-verified', awaitingReview: true, reviewReason: 'The sources disagree.' });
    expect(d).toMatchObject({ state: 'awaiting-review', reason: 'The sources disagree.' });
  });

  it('sends a repeated or weak verification to a person', () => {
    expect(deriveState({ ...base, discovery: 'both', verification: 'repeats-original-assertion' }).state).toBe('awaiting-review');
    expect(deriveState({ ...base, discovery: 'both', verification: 'weak-assertion' }).state).toBe('awaiting-review');
  });

  it('reports inconclusive observations as such, not as defects or passes', () => {
    expect(deriveState({ ...base, inconclusive: true, inconclusiveReason: 'The page did not settle.' })).toMatchObject({ state: 'inconclusive', reason: 'The page did not settle.' });
  });

  it('applies human decisions over everything else, and the latest one wins', () => {
    const verified: LifecycleInput = { ...base, discovery: 'both', verification: 'independently-verified' };
    expect(deriveState({ ...verified, decisions: [decision({ action: 'approve' })] }).state).toBe('human-accepted');
    expect(deriveState({ ...verified, decisions: [decision({ action: 'reject', note: 'Works as designed' })] })).toMatchObject({ state: 'rejected', reason: 'Works as designed' });
    expect(deriveState({ ...verified, decisions: [decision({ action: 'reject' }), decision({ action: 'approve' })] }).state).toBe('human-accepted');
    expect(deriveState({ ...verified, decisions: [decision({ action: 'duplicate', duplicateOf: 'D-1' })] })).toMatchObject({ state: 'duplicate' });
    expect(deriveState({ ...base, decisions: [decision({ action: 'reclassify', classification: 'confirmed' })] }).state).toBe('human-accepted');
    expect(deriveState({ ...base, decisions: [decision({ action: 'reclassify', classification: 'not-a-defect' })] }).state).toBe('rejected');
    expect(deriveState({ ...base, decisions: [decision({ action: 'reclassify', classification: 'intermittent' })] }).state).toBe('inconclusive');
    expect(deriveState({ ...base, decisions: [decision({ action: 'reclassify', classification: 'suspected' })] }).state).toBe('awaiting-review');
  });

  it('recognises a producer-marked duplicate', () => {
    expect(deriveState({ ...base, duplicateOf: 'D-9' }).state).toBe('duplicate');
  });
});

describe('transitions', () => {
  it('allow the intended pipeline and refuse nonsense', () => {
    expect(canTransition('ai-discovered', 'reproduced-verified')).toBe(true);
    expect(canTransition('reproduced-verified', 'human-accepted')).toBe(true);
    expect(canTransition('awaiting-review', 'rejected')).toBe(true);
    expect(canTransition('rejected', 'human-accepted')).toBe(false);
    expect(canTransition('rejected', 'awaiting-review')).toBe(true);
    expect(canTransition('duplicate', 'ai-discovered')).toBe(false);
    expect(canTransition('human-accepted', 'ai-discovered')).toBe(false);
    for (const s of LIFECYCLE_STATES) expect(canTransition(s, s)).toBe(false);
  });

  it('reserve acceptance and rejection for people and never let the system overrule one', () => {
    expect(canTransitionBy('awaiting-review', 'human-accepted', 'human')).toBe(true);
    expect(canTransitionBy('awaiting-review', 'human-accepted', 'system')).toBe(false);
    expect(canTransitionBy('awaiting-review', 'rejected', 'system')).toBe(false);
    expect(canTransitionBy('human-accepted', 'awaiting-review', 'system')).toBe(false);
    expect(canTransitionBy('human-accepted', 'awaiting-review', 'human')).toBe(true);
    expect(canTransitionBy('ai-discovered', 'reproduced-verified', 'system')).toBe(true);
  });
});

describe('independent verification', () => {
  const original = [{ assertion: 'The cart total is shown', expected: 'A total is visible' }];

  it('accepts a requirement-based check that failed again in a fresh session', () => {
    expect(assessVerification(original, [verifier()]).status).toBe('independently-verified');
  });

  it('does not accept a check that asserts what the model asserted', () => {
    const echo = verifier({ assertion: 'The cart total is shown.', expected: 'A total is visible' });
    expect(assessVerification(original, [echo]).status).toBe('repeats-original-assertion');
  });

  it('does not accept a re-run of the model’s own steps as a second source', () => {
    expect(assessVerification(original, [verifier({ independentSource: false })]).status).toBe('repeats-original-assertion');
  });

  it('does not accept an assertion that cannot establish the outcome', () => {
    for (const w of ['visibility-only', 'navigation-only', 'unrelated-assertion']) expect(assessVerification(original, [verifier({ weaknesses: [w] })]).status, w).toBe('weak-assertion');
  });

  it('needs reproduction in a fresh session', () => {
    expect(assessVerification(original, [verifier({ reproduced: false })]).status).toBe('unverified');
    expect(assessVerification(original, [verifier({ reproduced: null })]).status).toBe('unverified');
  });

  it('reports a passing or undecided independent check as not reproduced or inconclusive', () => {
    expect(assessVerification(original, [verifier({ outcome: 'pass' })]).status).toBe('not-reproduced');
    expect(assessVerification(original, [verifier({ outcome: 'inconclusive' })]).status).toBe('inconclusive');
    expect(assessVerification(original, []).status).toBe('unverified');
  });
});

describe('review time', () => {
  it('exists only when both timestamps were recorded', () => {
    expect(reviewDurationMs({ at: '2026-12-01T10:05:00.000Z' })).toBeNull();
    expect(reviewDurationMs({ openedAt: '2026-12-01T10:00:00.000Z', at: '2026-12-01T10:05:00.000Z' })).toBe(300_000);
  });

  it('rejects impossible or implausible intervals instead of guessing', () => {
    expect(reviewDurationMs({ openedAt: '2026-12-01T10:05:00.000Z', at: '2026-12-01T10:00:00.000Z' })).toBeNull();
    expect(reviewDurationMs({ openedAt: '2026-12-01T00:00:00.000Z', at: '2026-12-03T00:00:00.000Z' })).toBeNull();
    expect(reviewDurationMs({ openedAt: 'yesterday', at: '2026-12-01T10:00:00.000Z' })).toBeNull();
  });

  it('averages only the timed decisions and says how many that was', () => {
    const timed = { openedAt: '2026-12-01T10:00:00.000Z', at: '2026-12-01T10:02:00.000Z' };
    const timed2 = { openedAt: '2026-12-01T10:00:00.000Z', at: '2026-12-01T10:04:00.000Z' };
    const untimed = { at: '2026-12-01T10:09:00.000Z' };
    expect(averageReviewMs([timed, timed2, untimed])).toEqual({ averageMs: 180_000, timed: 2, total: 3 });
    expect(averageReviewMs([untimed])).toEqual({ averageMs: null, timed: 0, total: 1 });
    expect(averageReviewMs([])).toEqual({ averageMs: null, timed: 0, total: 0 });
  });
});
