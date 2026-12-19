import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { tempDir } from '../support/fixtures.ts';
import { finding, hybrid, liveRun, run } from '../support/quality-fixtures.ts';

/** Seeds stored reports directly, so no browser is needed: the endpoints read what is on disk. */

const dataDir = tempDir('qa-api-insights-');
let app: ReturnType<typeof createApp>;
let api: string;

const RUN_A = run().id;
const RUN_B = liveRun([finding({ discoverySource: 'ai-check' }), finding({ id: 'F-002', title: 'Search is case sensitive', severity: 'minor', discoverySource: 'ai-suspicion', classification: 'suspected-defect', verificationStatus: 'not-attempted' })]);
const HYBRID = hybrid();

function seed(kind: 'runs' | 'hybrid', id: string, body: unknown) {
  const dir = path.join(dataDir, kind, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'report.json'), JSON.stringify(body));
}

beforeAll(async () => {
  seed('runs', RUN_A, run());
  seed('runs', RUN_B.id, RUN_B);
  // A report from before V2 existed: no discovery source, evidence, account or v2 block.
  const old = run({ id: '77777777-7777-4777-8777-777777777777', label: 'Saved by V1', account: undefined, startedAt: '2026-11-01T10:00:00.000Z' }, [finding({ id: 'F-9', discoverySource: undefined, evidence: undefined, account: undefined, businessImpact: undefined, screenshot: undefined })]);
  seed('runs', old.id, old);
  seed('hybrid', HYBRID.id, HYBRID);
  app = createApp({ dataDir, authorizedTargets: ['http://127.0.0.1:4410'], env: { LIVE_MODE_ENABLED: '0' } });
  api = await app.listen(0);
});

afterAll(async () => {
  await app.close();
});

const get = async <T>(p: string) => (await (await fetch(`${api}${p}`)).json()) as T;
const post = (p: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${api}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

interface Overview {
  executions: Array<{ key: string; kind: string; supersededBy: string | null; trust: string; usage: { costUsd: number | null }; defects: { total: number; accepted: number } }>;
  evaluations: unknown[];
  scopeNotice: string;
  config: { source: string; weights: Record<string, number> };
}

describe('insights API', () => {
  it('lists every stored execution, including one saved before V2, with trust shown as agent reliability', async () => {
    const o = await get<Overview>('/api/insights/overview');
    expect(o.executions.map((e) => e.key).sort()).toEqual([`hybrid:${HYBRID.id}`, `run:${RUN_A}`, `run:${RUN_B.id}`, 'run:77777777-7777-4777-8777-777777777777'].sort());
    expect(o.scopeNotice).toMatch(/does not say whether the application is ready to release/);
    expect(o.config).toMatchObject({ source: 'defaults', weights: { critical: 10, high: 5, medium: 2, low: 1 } });
    expect(o.evaluations).toEqual([]);
  });

  it('shows cost as unavailable-safe: tokens only where a paid model ran', async () => {
    const o = await get<Overview>('/api/insights/overview');
    const free = o.executions.find((e) => e.key === `run:${RUN_A}`)!;
    const paid = o.executions.find((e) => e.key === `run:${RUN_B.id}`)!;
    expect(free.usage).toMatchObject({ costUsd: 0, inputTokens: null });
    expect(paid.usage).toMatchObject({ costUsd: 1.5, inputTokens: 300_000 });
  });

  it('assesses one execution with metrics, coverage and a trust verdict that is not release approval', async () => {
    const a = await get<{ basis: string; trust: { scope: string; result: string; notice: string }; live: { kind: string }; benchmark: unknown; coverage: { total: number }; records: unknown[] }>(`/api/insights/executions/run/${RUN_A}`);
    expect(a).toMatchObject({ basis: 'live', trust: { scope: 'agent-reliability' }, live: { kind: 'live' }, benchmark: null });
    expect(a.trust.result).toBe('inconclusive');
    expect(a.coverage.total).toBe(2);
    const missing = await fetch(`${api}/api/insights/executions/run/99999999-9999-4999-8999-999999999999`);
    expect(missing.status).toBe(404);
  });

  it('hides a run that is half of a hybrid execution from the combined defect list, so it is not counted twice', async () => {
    // The seeded hybrid execution names RUN_B as its AI source.
    const o = await get<Overview>('/api/insights/overview');
    expect(o.executions.find((e) => e.key === `run:${RUN_B.id}`)!.supersededBy).toBe(HYBRID.id);
    expect(o.executions.find((e) => e.key === `run:${RUN_A}`)!.supersededBy).toBeNull();
    const all = await get<{ records: Array<{ execution: { id: string } }>; hiddenAsPartOfHybrid: string[] }>('/api/insights/defects');
    expect(all.records.some((r) => r.execution.id === RUN_B.id)).toBe(false);
    expect(all.hiddenAsPartOfHybrid).toContain(RUN_B.id);
    const direct = await get<{ records: Array<{ execution: { id: string } }> }>(`/api/insights/defects?execution=run:${RUN_B.id}`);
    expect(direct.records.length).toBeGreaterThan(0);
  });

  it('records a review beside the original and changes the derived state, never the stored report', async () => {
    const path1 = path.join(dataDir, 'runs', RUN_B.id, 'report.json');
    const before = (await import('node:fs')).readFileSync(path1, 'utf8');
    const opened = new Date(Date.now() - 90_000).toISOString();
    const res = await post('/api/insights/review', { executionKey: `run:${RUN_B.id}`, id: 'F-001', action: 'approve', note: 'Reproduced by hand', openedAt: opened });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: { state: string; discovery: string; decisions: Array<{ openedAt?: string }> } };
    expect(body.record).toMatchObject({ state: 'human-accepted', discovery: 'ai' });
    expect(body.record.decisions[0]!.openedAt).toBe(opened);
    expect((await import('node:fs')).readFileSync(path1, 'utf8')).toBe(before);
    const a = await get<{ live: { reviewTime: { averageMs: number | null; timed: number }; accepted: { humanAccepted: number } } }>(`/api/insights/executions/run/${RUN_B.id}`);
    expect(a.live.accepted.humanAccepted).toBe(1);
    expect(a.live.reviewTime.timed).toBe(1);
    expect(a.live.reviewTime.averageMs).toBeGreaterThan(80_000);
  });

  it('measures no review time when the page did not send when the item was opened', async () => {
    const res = await post('/api/insights/review', { executionKey: `run:${RUN_B.id}`, id: 'F-002', action: 'reject', note: 'Not a defect' });
    expect(res.status).toBe(201);
    const a = await get<{ live: { reviewTime: { timed: number; total: number } } }>(`/api/insights/executions/run/${RUN_B.id}`);
    expect(a.live.reviewTime).toMatchObject({ timed: 1, total: 2 });
  });

  it('supports duplicate and refuses unknown items, bad shapes and cross-origin writes', async () => {
    expect((await post('/api/insights/review', { executionKey: `hybrid:${HYBRID.id}`, id: 'D-aaaa1111', action: 'duplicate', duplicateOf: 'D-other' })).status).toBe(201);
    const a = await get<{ records: Array<{ state: string }> }>(`/api/insights/executions/hybrid/${HYBRID.id}`);
    expect(a.records[0]!.state).toBe('duplicate');
    expect((await post('/api/insights/review', { executionKey: `run:${RUN_B.id}`, id: 'F-404', action: 'approve' })).status).toBe(404);
    expect((await post('/api/insights/review', { executionKey: 'bogus', id: 'x', action: 'approve' })).status).toBe(400);
    expect((await post('/api/insights/review', { executionKey: `run:${RUN_B.id}`, id: 'F-001', action: 'reclassify' })).status).toBe(400);
    expect((await post('/api/insights/review', { executionKey: `run:${RUN_B.id}`, id: 'F-001', action: 'approve' }, { Origin: 'http://evil.example' })).status).toBe(403);
  });

  it('serves an empty workspace without error', async () => {
    const empty = createApp({ dataDir: tempDir('qa-api-empty-'), authorizedTargets: [], env: { LIVE_MODE_ENABLED: '0' } });
    const base = await empty.listen(0);
    try {
      const o = (await (await fetch(`${base}/api/insights/overview`)).json()) as Overview;
      expect(o.executions).toEqual([]);
      expect(o.evaluations).toEqual([]);
      const d = (await (await fetch(`${base}/api/insights/defects`)).json()) as { records: unknown[] };
      expect(d.records).toEqual([]);
    } finally {
      await empty.close();
    }
  });

  it('falls back to defaults and says so when the quality configuration is invalid', async () => {
    writeFileSync(path.join(dataDir, 'quality.config.json'), JSON.stringify({ weights: { critical: -3 } }));
    const c = await get<{ source: string; errors: string[] }>('/api/insights/config');
    expect(c.source).toBe('defaults');
    expect(c.errors.join(' ')).toMatch(/quality\.config\.json/);
    writeFileSync(path.join(dataDir, 'quality.config.json'), JSON.stringify({ weights: { critical: 20 }, gates: { 'high-detection': { threshold: 0.8 } } }));
    const ok = await get<{ source: string; config: { weights: { critical: number }; gates: Record<string, { threshold: number }> } }>('/api/insights/config');
    expect(ok.source).toBe('quality.config.json');
    expect(ok.config.weights.critical).toBe(20);
    expect(ok.config.gates['high-detection']!.threshold).toBe(0.8);
  });
});
