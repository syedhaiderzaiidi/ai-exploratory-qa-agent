import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { createDemoStore } from '../../src/demo-store/server.ts';
import { parseDefects } from '../../src/demo-store/defects.ts';
import type { HybridReport } from '../../src/shared/hybrid.ts';
import { DEMO_CREDENTIALS, tempDir } from '../support/fixtures.ts';

let store: ReturnType<typeof createDemoStore>;
let app: ReturnType<typeof createApp>;
let api: string;
let target: string;
const regressionDir = path.join(tempDir('qa-regression-'), 'tests');

beforeAll(async () => {
  store = createDemoStore({ port: 0, defects: parseDefects('cart-total-drops-line') });
  target = await store.listen();
  const origin = new URL(target).origin;
  app = createApp({ dataDir: tempDir('qa-api-hybrid-'), authorizedTargets: [origin], sandboxOrigins: [origin], env: { LIVE_MODE_ENABLED: '0' }, regressionDir });
  api = await app.listen(0);
});

afterAll(async () => {
  await app.close();
  await store.close();
});

const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${api}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const config = (extra: object = {}) => ({
  targetUrl: `${target}/`,
  requirements: 'REQ-CART-02: The cart total equals the sum of all line subtotals.',
  credentials: DEMO_CREDENTIALS,
  account: { alias: 'demo-buyer', role: 'Shopper' },
  ...extra,
});

interface View {
  report: HybridReport;
  running: boolean;
  queue: unknown[];
  defects: Array<{ id: string; status: string; awaitingReview: boolean }>;
  candidates: Array<{ id: string; approval: string }>;
}

async function finished(id: string): Promise<View> {
  for (let i = 0; i < 600; i++) {
    const res = await fetch(`${api}/api/hybrid/${id}`);
    if (res.ok) {
      const view = (await res.json()) as View;
      if (!view.running) return view;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('execution did not finish');
}

describe('hybrid API', () => {
  let id: string;

  it('runs deterministic verification with no API spend and lists it', async () => {
    const res = await post('/api/hybrid', { mode: 'verify', config: config() });
    expect(res.status).toBe(202);
    id = ((await res.json()) as { id: string }).id;
    const view = await finished(id);
    expect(view.report).toMatchObject({ status: 'completed', mode: 'verify', metrics: { costUsd: 0, confirmedDefects: 1 } });
    expect(JSON.stringify(view)).not.toContain(DEMO_CREDENTIALS.password);
    const list = (await (await fetch(`${api}/api/hybrid`)).json()) as Array<{ id: string }>;
    expect(list.map((x) => x.id)).toContain(id);
    const shot = view.report.defects[0]!.evidence[0]!;
    expect((await fetch(`${api}/api/hybrid/${id}/screenshots/${shot.file}`)).headers.get('content-type')).toBe('image/png');
  }, 180_000);

  it('records review decisions beside the original report, which stays unchanged', async () => {
    const before = (await (await fetch(`${api}/api/hybrid/${id}`)).json()) as View;
    const defect = before.report.defects[0]!.id;
    const res = await post(`/api/hybrid/${id}/review`, { target: 'defect', id: defect, action: 'reject', note: 'expected behaviour' });
    expect(res.status).toBe(201);
    const after = (await res.json()) as View;
    expect(after.defects[0]!.status).toBe('not-a-defect');
    expect(after.report.defects[0]!.status).toBe('confirmed');
    expect((await post(`/api/hybrid/${id}/review`, { target: 'defect', id: 'D-nothing', action: 'approve' })).status).toBe(404);
    expect((await post(`/api/hybrid/${id}/review`, { target: 'defect', id: defect, action: 'reclassify' })).status).toBe(400);
  });

  it('creates a regression test only after approval', async () => {
    const view = (await (await fetch(`${api}/api/hybrid/${id}`)).json()) as View;
    const candidate = view.candidates[0]!.id;
    expect((await post(`/api/hybrid/${id}/candidates/${candidate}/promote`, {})).status).toBe(409);
    expect(existsSync(regressionDir)).toBe(false);
    await post(`/api/hybrid/${id}/review`, { target: 'candidate', id: candidate, action: 'approve' });
    const res = await post(`/api/hybrid/${id}/candidates/${candidate}/promote`, {});
    expect(res.status).toBe(201);
    const source = readFileSync(path.join(regressionDir, `${candidate}.spec.ts`), 'utf8');
    expect(source).toContain('runCheck("cart.total"');
    expect(source).not.toContain(DEMO_CREDENTIALS.password);
  });

  it('exports Markdown, HTML and JSON with the review decisions', async () => {
    for (const format of ['json', 'md', 'html']) {
      const res = await fetch(`${api}/api/hybrid/${id}/export?format=${format}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toContain('attachment');
      const body = await res.text();
      expect(body).toContain('cart.total');
      expect(body).toContain('expected behaviour');
      expect(body).not.toContain(DEMO_CREDENTIALS.password);
    }
    expect((await fetch(`${api}/api/hybrid/${id}/export?format=pdf`)).status).toBe(400);
  });

  it('reconciles a saved execution without credentials or cost', async () => {
    const res = await post('/api/hybrid', { mode: 'reconcile', deterministicIds: [id] });
    expect(res.status).toBe(202);
    const view = await finished(((await res.json()) as { id: string }).id);
    expect(view.report.comparisons[0]!.category).toBe('deterministic-only');
    expect(view.report.metrics.costUsd).toBe(0);
  });

  it('marks an execution cut off by a restart as interrupted', async () => {
    const saved = (await app.hybridStore.load(id))!;
    const orphan = { ...saved, id: '11111111-1111-4111-8111-111111111111', status: 'running' as const };
    await app.hybridStore.save(orphan);
    await app.hybridStore.markInterrupted();
    expect(await app.hybridStore.load(orphan.id)).toMatchObject({ status: 'failed', stopReason: expect.stringContaining('Interrupted') });
  });

  it('keeps the authorization, spend and origin restrictions', async () => {
    expect((await post('/api/hybrid', { mode: 'verify', config: config({ targetUrl: 'https://example.com/' }) })).status).toBe(403);
    const live = await post('/api/hybrid', { mode: 'hybrid', config: config({ provider: 'anthropic', budgetUsd: 1 }) });
    expect(live.status).toBe(409);
    expect(((await live.json()) as { error: string }).error).toContain('no mock result was substituted');
    expect((await post('/api/hybrid', { mode: 'verify', config: config() }, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('/api/hybrid', { mode: 'investigate', config: config() })).status).toBe(400);
    expect((await post('/api/hybrid', { mode: 'reconcile' })).status).toBe(400);
    expect((await post('/api/hybrid', { mode: 'reconcile', deterministicIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(404);
    expect((await fetch(`${api}/api/hybrid/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });
});
