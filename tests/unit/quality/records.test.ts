import { describe, expect, it } from 'vitest';
import { duplicateGroups, evidenceUrl, hasReproducibleEvidence, isAccepted, recordsFromHybrid, recordsFromRun } from '../../../src/quality/records.ts';
import { defect, finding, hybrid, liveRun, result, run } from '../../support/quality-fixtures.ts';

describe('records from an ordinary run', () => {
  it('attributes a model-free run to deterministic discovery and treats its reproduced finding as verified', () => {
    const [r] = recordsFromRun(run());
    expect(r).toMatchObject({ discovery: 'deterministic', verification: 'reproduced', state: 'reproduced-verified', severity: 'critical', severityStored: 'critical', requirementId: 'REQ-CART-02' });
    expect(r!.account).toEqual({ alias: 'demo-buyer', role: 'Shopper' });
  });

  it('keeps an AI finding that was only replayed awaiting a person, whatever its confidence', () => {
    const [r] = recordsFromRun(liveRun([finding({ discoverySource: 'ai-check', confidence: 'high' })]));
    expect(r).toMatchObject({ discovery: 'ai', discoveryDetail: 'ai-check', verification: 'reproduced', state: 'awaiting-review' });
    expect(r!.stateReason).toMatch(/independent/i);
  });

  it('attributes model-free audits and invariants to deterministic discovery even inside a live run', () => {
    const records = recordsFromRun(liveRun([finding({ id: 'F-1', discoverySource: 'audit' }), finding({ id: 'F-2', discoverySource: 'invariant' }), finding({ id: 'F-3', discoverySource: 'ai-suspicion' })]));
    expect(records.map((r) => r.discovery)).toEqual(['deterministic', 'deterministic', 'ai']);
  });

  it('shows an unreproduced AI suspicion as AI-discovered, not as confirmed', () => {
    const [r] = recordsFromRun(liveRun([finding({ classification: 'suspected-defect', verificationStatus: 'not-attempted', discoverySource: 'ai-suspicion' })]));
    expect(r).toMatchObject({ state: 'ai-discovered', verification: 'unverified', reproduced: null });
  });

  it('lists inconclusive observations but not blocked tests, notes or automation failures', () => {
    const records = recordsFromRun(
      run({}, [finding({ id: 'a', classification: 'inconclusive' }), finding({ id: 'b', classification: 'blocked-test' }), finding({ id: 'c', classification: 'observation' }), finding({ id: 'd', classification: 'automation-failure' }), finding({ id: 'e', classification: 'accessibility-violation' })]),
    );
    expect(records.map((r) => [r.id, r.state, r.kind])).toEqual([['a', 'inconclusive', 'defect'], ['e', 'reproduced-verified', 'accessibility']]);
  });

  it('carries evidence as before/after pairs plus the failure screenshot, with the original file names', () => {
    const [r] = recordsFromRun(run());
    expect(r!.evidence).toHaveLength(2);
    expect(r!.evidence[0]).toMatchObject({ caption: 'Step 3: Open the cart', before: { store: 'runs', file: 'f1-before.png' }, after: { file: 'f1-after.png' } });
    expect(evidenceUrl(r!.evidence[0]!.before!)).toBe('/api/runs/11111111-1111-4111-8111-111111111111/screenshots/f1-before.png');
  });

  it('applies a human decision without changing the stored finding or its discovery', () => {
    const f = finding({ discoverySource: 'ai-check' });
    const before = JSON.stringify(f);
    const [accepted] = recordsFromRun(liveRun([f]), { 'F-001': [{ action: 'approve', at: '2026-12-01T11:00:00.000Z' }] });
    expect(accepted).toMatchObject({ state: 'human-accepted', discovery: 'ai', verification: 'reproduced' });
    expect(JSON.stringify(f)).toBe(before);
  });

  it('reads reports saved before the V2 fields existed', () => {
    const old = finding({ discoverySource: undefined, businessImpact: undefined, signature: undefined, occurrences: undefined, evidenceQuality: undefined, evidence: undefined, account: undefined });
    const [r] = recordsFromRun(run({ account: undefined }, [old]));
    expect(r).toMatchObject({ id: 'F-001', occurrences: 1, evidence: [{ single: { file: 'f1.png' } }] });
    expect(r!.account).toBeUndefined();
    expect(r!.businessImpact).toBeUndefined();
  });
});

describe('records from a hybrid execution', () => {
  it('reaches reproduced-and-verified through an independent check and keeps both discovery channels', () => {
    const [r] = recordsFromHybrid(hybrid());
    expect(r).toMatchObject({ discovery: 'both', verification: 'independently-verified', state: 'reproduced-verified', reproduced: true, checkId: 'cart.total', priority: 'P1' });
    expect(r!.evidence[0]).toMatchObject({ caption: 'Open the cart', before: { file: 'e1-before.png' }, after: { file: 'e1-after.png' } });
    expect(r!.reproducibleEvidence).toBe(true);
  });

  it('does not count a verification that only repeats the model’s assertion', () => {
    const h = hybrid([defect()], {
      ai: [result({ id: 'ai1', source: 'ai', assertion: 'Cart total equals the sum of the line subtotals', expected: 'Cart total is the sum of the lines' })],
    });
    const [r] = recordsFromHybrid(h);
    expect(r).toMatchObject({ verification: 'repeats-original-assertion', state: 'awaiting-review' });
  });

  it('does not count a replay of the model’s own steps as an independent source', () => {
    const h = hybrid([defect({ discovery: 'ai' })], undefined, {
      sources: [
        { role: 'ai', executionId: '22222222-2222-4222-8222-222222222222', label: 'x', live: true, independent: true },
        { role: 'replay', executionId: '33333333-3333-4333-8333-333333333333', label: 'replay', live: false, independent: false },
      ],
    });
    expect(recordsFromHybrid(h)[0]).toMatchObject({ verification: 'repeats-original-assertion', state: 'awaiting-review' });
  });

  it('keeps an AI-only defect awaiting review even when marked confirmed by its own replay', () => {
    const h = hybrid([defect({ discovery: 'ai', resultIds: ['ai1'], status: 'confirmed' })], { deterministic: [] });
    expect(recordsFromHybrid(h)[0]).toMatchObject({ discovery: 'ai', verification: 'reproduced', state: 'awaiting-review' });
  });

  it('honours the registry’s request for a person to look', () => {
    const h = hybrid([defect({ awaitingReview: true, reviewReason: 'The AI reported a failure where the deterministic check passed.' })]);
    expect(recordsFromHybrid(h)[0]).toMatchObject({ state: 'awaiting-review', stateReason: 'The AI reported a failure where the deterministic check passed.' });
  });

  it('reports an intermittent failure as inconclusive', () => {
    const h = hybrid([defect({ status: 'intermittent', awaitingReview: true })], { deterministic: [result({ id: 'det1', reproduced: false })] });
    expect(recordsFromHybrid(h)[0]!.state).toBe('inconclusive');
  });

  it('applies reviews and keeps the original attribution', () => {
    const h = hybrid([defect({ discovery: 'deterministic' })]);
    const rejected = recordsFromHybrid(h, { 'D-aaaa1111': [{ action: 'reject', note: 'Works as designed', at: '2026-12-02T00:00:00.000Z' }] })[0]!;
    expect(rejected).toMatchObject({ state: 'rejected', discovery: 'deterministic', stateReason: 'Works as designed' });
    expect(rejected.evidence).toHaveLength(1);
  });

  it('counts merged findings as occurrences', () => {
    const h = hybrid([defect({ findingIds: ['F-1', 'F-2', 'F-3'] })]);
    expect(recordsFromHybrid(h)[0]!.occurrences).toBe(3);
  });

  it('groups records with the same failure signature', () => {
    const a = recordsFromRun(run({}, [finding({ id: 'a', signature: 'x|y' }), finding({ id: 'b', signature: 'x|y' }), finding({ id: 'c', signature: 'other' })]));
    const groups = [...duplicateGroups(a).values()].map((g) => g.map((r) => r.id));
    expect(groups).toEqual([['a', 'b'], ['c']]);
  });
});

describe('reproducible evidence and acceptance', () => {
  it('needs a reproduction, steps and a picture', () => {
    const base = { reproduced: true as boolean | null, steps: ['a'], evidence: [{ caption: 'x', single: { store: 'runs' as const, executionId: 'e', file: 'f.png' } }] };
    expect(hasReproducibleEvidence(base)).toBe(true);
    expect(hasReproducibleEvidence({ ...base, steps: [] })).toBe(false);
    expect(hasReproducibleEvidence({ ...base, evidence: [] })).toBe(false);
    expect(hasReproducibleEvidence({ ...base, reproduced: false })).toBe(false);
    expect(hasReproducibleEvidence({ ...base, reproduced: null })).toBeNull();
  });

  it('treats verified and human-accepted defects as accepted, never advisory findings or rejected ones', () => {
    expect(isAccepted({ state: 'reproduced-verified', kind: 'defect' })).toBe(true);
    expect(isAccepted({ state: 'human-accepted', kind: 'defect' })).toBe(true);
    expect(isAccepted({ state: 'human-accepted', kind: 'usability' })).toBe(false);
    expect(isAccepted({ state: 'rejected', kind: 'defect' })).toBe(false);
    expect(isAccepted({ state: 'awaiting-review', kind: 'defect' })).toBe(false);
  });
});
