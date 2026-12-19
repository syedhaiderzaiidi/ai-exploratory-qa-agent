import { describe, expect, it } from 'vitest';
import { coverageFromHybrid, coverageFromRun } from '../../../src/quality/coverage.ts';
import { compareExecutions, filterExecutions, groupByVersion, sortExecutions, summarizeHybrid, summarizeRun, trend } from '../../../src/quality/executions.ts';
import { evaluateGates } from '../../../src/quality/gates.ts';
import { facetCounts, filterDefects, groupDefects, sortDefects } from '../../../src/quality/filter.ts';
import { liveMetrics } from '../../../src/quality/live.ts';
import { recordsFromHybrid, recordsFromRun } from '../../../src/quality/records.ts';
import { defect, finding, hybrid, liveRun, run } from '../../support/quality-fixtures.ts';

const summaryOf = (report: ReturnType<typeof run>) => {
  const records = recordsFromRun(report);
  const live = liveMetrics({ records, costUsd: report.usage.mock ? 0 : report.usage.actualCostUsd });
  const trust = evaluateGates({ benchmark: null, runComplete: report.status === 'completed', accepted: records.filter((r) => r.state === 'reproduced-verified' || r.state === 'human-accepted').map((r) => ({ id: r.id, reproducible: r.reproducibleEvidence })) });
  return summarizeRun(report, records, live, coverageFromRun(report), trust);
};

describe('defect filters', () => {
  const records = recordsFromRun(
    liveRun([
      finding({ id: 'a', title: 'Cart total wrong', severity: 'critical', discoverySource: 'ai-check', requirementId: 'REQ-CART-02' }),
      finding({ id: 'b', title: 'Search is case sensitive', severity: 'minor', discoverySource: 'audit', requirementId: 'REQ-SEARCH-01', classification: 'suspected-defect', verificationStatus: 'not-attempted' }),
      finding({ id: 'c', title: 'Low contrast', severity: 'major', discoverySource: 'audit', classification: 'accessibility-violation', requirementId: undefined }),
      finding({ id: 'd', title: 'Cart total wrong on mobile', severity: 'critical', discoverySource: 'ai-check', signature: 'dup', requirementId: 'REQ-CART-02' }),
      finding({ id: 'e', title: 'Cart total wrong (again)', severity: 'critical', discoverySource: 'ai-check', signature: 'dup', requirementId: 'REQ-CART-02' }),
    ]),
  );

  it('filters by severity, state, discovery source and verification status', () => {
    expect(filterDefects(records, { severities: ['critical'] }).map((r) => r.id)).toEqual(['a', 'd', 'e']);
    expect(filterDefects(records, { severities: ['medium', 'high'] }).map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterDefects(records, { discoveries: ['deterministic'] }).map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterDefects(records, { states: ['deterministically-discovered'] }).map((r) => r.id)).toEqual(['b']);
    expect(filterDefects(records, { verifications: ['reproduced'] }).map((r) => r.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(filterDefects(records, { kinds: ['accessibility'] }).map((r) => r.id)).toEqual(['c']);
  });

  it('combines filters, and the combination narrows', () => {
    expect(filterDefects(records, { severities: ['critical'], discoveries: ['ai'], states: ['awaiting-review'] })).toHaveLength(3);
    expect(filterDefects(records, { severities: ['low'] })).toEqual([]);
  });

  it('searches every word across id, title, requirement and text, ignoring case', () => {
    expect(filterDefects(records, { text: 'CART mobile' }).map((r) => r.id)).toEqual(['d']);
    expect(filterDefects(records, { text: 'req-search' }).map((r) => r.id)).toEqual(['b']);
    expect(filterDefects(records, { text: 'nothing like this' })).toEqual([]);
    expect(filterDefects(records, { text: '   ' })).toHaveLength(5);
  });

  it('sorts the most severe first and puts what needs a person ahead of what is settled', () => {
    expect(sortDefects(records).map((r) => r.severity)).toEqual(['critical', 'critical', 'critical', 'high', 'medium']);
  });

  it('groups duplicates and counts the reports behind a group', () => {
    const groups = groupDefects(records);
    const dup = groups.find((g) => g.members.length === 2)!;
    expect(dup.members.map((m) => m.id).sort()).toEqual(['d', 'e']);
    expect(dup.reports).toBe(2);
    expect(groups).toHaveLength(4);
  });

  it('counts facets for the filter chips', () => {
    const f = facetCounts(records);
    expect(f.severity).toMatchObject({ critical: 3, high: 1, medium: 1, low: 0 });
    expect(f.state['awaiting-review']).toBe(3);
  });

  it('copes with an empty list', () => {
    expect(filterDefects([], { text: 'x', severities: ['critical'] })).toEqual([]);
    expect(groupDefects([])).toEqual([]);
    expect(facetCounts([]).severity.critical).toBe(0);
  });
});

describe('execution history', () => {
  const free = summaryOf(run());
  const paid = summaryOf(liveRun([finding({ discoverySource: 'ai-check' })], { id: '55555555-5555-4555-8555-555555555555', startedAt: '2026-12-05T10:00:00.000Z', durationMs: 120_000 }));
  const cheap = summaryOf(liveRun([], { id: '66666666-6666-4666-8666-666666666666', startedAt: '2026-12-03T10:00:00.000Z', durationMs: 90_000, usage: { calls: 3, inputTokens: 1000, outputTokens: 100, estimatedCostUsd: 0.1, actualCostUsd: 0.02, mock: false } }));

  it('shows model and provider, cost and tokens only where a paid model ran', () => {
    expect(free.usage).toMatchObject({ costUsd: 0, inputTokens: null, outputTokens: null, mock: true });
    expect(paid.provider).toMatchObject({ id: 'anthropic', model: 'claude-opus-5-5', live: true });
    expect(paid.usage).toMatchObject({ costUsd: 1.5, inputTokens: 300_000, mock: false });
  });

  it('filters by provider, model, status, text and date', () => {
    const all = [free, paid, cheap];
    expect(filterExecutions(all, { provider: 'anthropic' })).toHaveLength(2);
    expect(filterExecutions(all, { model: 'claude-opus-5-5' })).toHaveLength(2);
    expect(filterExecutions(all, { model: 'none' })).toHaveLength(1);
    expect(filterExecutions(all, { text: 'live exploration' })).toHaveLength(2);
    expect(filterExecutions(all, { from: '2026-12-04T00:00:00.000Z' })).toEqual([paid]);
    expect(filterExecutions(all, { status: 'failed' })).toEqual([]);
    expect(filterExecutions(all, { evaluated: true })).toEqual([]);
  });

  it('sorts by cost and puts missing values last in both directions', () => {
    const noCost = { ...free, usage: { ...free.usage, costUsd: null } };
    expect(sortExecutions([paid, noCost, cheap], 'costUsd', 'asc').map((e) => e.usage.costUsd)).toEqual([0.02, 1.5, null]);
    expect(sortExecutions([paid, noCost, cheap], 'costUsd', 'desc').map((e) => e.usage.costUsd)).toEqual([1.5, 0.02, null]);
    expect(sortExecutions([paid, cheap, free], 'startedAt', 'desc').map((e) => e.id)).toEqual([paid.id, cheap.id, free.id]);
  });

  it('draws trends oldest first and leaves gaps instead of zeros', () => {
    const t = trend([paid, free, cheap], 'precision');
    expect(t.map((p) => p.value)).toEqual([null, null, null]);
    expect(trend([paid, free, cheap], 'costUsd').map((p) => p.value)).toEqual([0, 0.02, 1.5]);
    expect(trend([paid, free, cheap], 'durationMs').map((p) => p.key)).toEqual([free.key, cheap.key, paid.key]);
  });

  it('compares two executions and gives no change where either figure is missing', () => {
    const d = compareExecutions(cheap, paid);
    expect(d.find((x) => x.metric === 'Cost (USD)')).toMatchObject({ a: 0.02, b: 1.5, change: 1.48 });
    expect(d.find((x) => x.metric === 'Weighted precision')!.change).toBeNull();
    expect(compareExecutions(free, paid).find((x) => x.metric === 'Input tokens')!.change).toBeNull();
  });

  it('groups by version without inventing one', () => {
    const groups = groupByVersion([free, paid, cheap]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.version).toBe('agent 2.1.0');
    const h = summarizeHybrid(hybrid([defect()], undefined, { appVersion: '1.4.2' }), [], liveMetrics({ records: [] }), coverageFromHybrid(hybrid()), evaluateGates({ runComplete: true, accepted: [] }));
    expect(groupByVersion([free, h]).map((g) => g.version).sort()).toEqual(['1.4.2', 'agent 2.1.0']);
  });

  it('summarises a hybrid execution and its accepted defects', () => {
    const h = hybrid();
    const records = recordsFromHybrid(h);
    const s = summarizeHybrid(h, records, liveMetrics({ records, costUsd: h.metrics.costUsd }), coverageFromHybrid(h), evaluateGates({ runComplete: true, accepted: [{ id: 'D', reproducible: true }] }));
    expect(s).toMatchObject({ kind: 'hybrid', mode: 'hybrid', appVersion: null, defects: { total: 1, accepted: 1 }, costPerAcceptedDefectUsd: null });
    expect(s.usage).toMatchObject({ costUsd: 1.5, inputTokens: 300_000 });
  });
});
