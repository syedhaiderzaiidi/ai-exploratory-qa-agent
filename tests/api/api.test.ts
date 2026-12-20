import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { createDemoStore } from '../../src/demo-store/server.ts';
import { parseDefects } from '../../src/demo-store/defects.ts';
import type { RunReport } from '../../src/shared/schemas.ts';
import { DEMO_CREDENTIALS, demoRequirements, tempDir } from '../support/fixtures.ts';

let store: ReturnType<typeof createDemoStore>;
let app: ReturnType<typeof createApp>;
let api: string;
let target: string;

beforeAll(async () => {
  store = createDemoStore({ port: 0, defects: parseDefects('cart-total-drops-line') });
  target = await store.listen();
  const origin = new URL(target).origin;
  app = createApp({
    dataDir: tempDir('qa-api-'),
    authorizedTargets: [origin],
    sandboxOrigins: [origin],
    env: { LIVE_MODE_ENABLED: '0' },
    demoRequirements: demoRequirements(),
  });
  api = await app.listen(0);
});

afterAll(async () => {
  await app.close();
  await store.close();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${api}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const validRun = () => ({ targetUrl: `${target}/`, requirements: demoRequirements(), credentials: DEMO_CREDENTIALS, maxSteps: 40, label: 'API test' });

async function waitFor(id: string): Promise<RunReport> {
  for (let i = 0; i < 240; i++) {
    const r = (await (await fetch(`${api}/api/runs/${id}`)).json()) as RunReport;
    if (r.status !== 'running' && r.status !== 'queued' && app.activeRuns() === 0) return r;
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('run did not finish');
}

describe('API', () => {
  it('health and config expose authorized targets and a blocked live status by default', async () => {
    expect((await fetch(`${api}/api/health`)).status).toBe(200);
    const cfg = await (await fetch(`${api}/api/config`)).json();
    expect(cfg.authorizedTargets).toEqual([new URL(target).origin]);
    expect(cfg.live.available).toBe(false);
    expect(cfg.defaults).toEqual({ maxSteps: 20, budgetUsd: 0, provider: 'deterministic' });
    expect(JSON.stringify(cfg)).not.toMatch(/cart-total-drops-line/);
  });

  it('rejects invalid configuration with field-level issues', async () => {
    const res = await post('/api/runs', { targetUrl: 'not a url', requirements: 'x' });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.issues.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(['targetUrl', 'requirements']));
  });

  it('rejects malformed JSON, wrong content type and oversized bodies', async () => {
    expect((await fetch(`${api}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' })).status).toBe(400);
    expect((await fetch(`${api}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status).toBe(415);
    const big = { ...validRun(), requirements: 'x'.repeat(300_000) };
    expect((await post('/api/runs', big)).status).toBe(413);
  });

  it('refuses unauthorized targets', async () => {
    const res = await post('/api/runs', { ...validRun(), targetUrl: 'https://example.com/' });
    expect(res.status).toBe(403);
  });

  it('refuses live mode with reasons and never substitutes a mock result', async () => {
    const res = await post('/api/runs', { ...validRun(), provider: 'anthropic', budgetUsd: 1 });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/no mock result was substituted/);
    expect(body.reasons.join(' ')).toMatch(/ANTHROPIC_API_KEY/);
    expect(app.activeRuns()).toBe(0);
  });

  it('blocks cross-origin writes and unexpected Host headers (DNS rebinding)', async () => {
    expect((await post('/api/runs', validRun(), { Origin: 'https://evil.example' })).status).toBe(403);
    const status = await new Promise<number>((resolve) => {
      const u = new URL(api);
      http.get({ host: u.hostname, port: u.port, path: '/api/health', headers: { Host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0));
    });
    expect(status).toBe(421);
  });

  it('runs end to end, streams events and exports JSON, Markdown and HTML', async () => {
    const res = await post('/api/runs', validRun());
    expect(res.status).toBe(202);
    const { id } = await res.json();
    const events = await (await fetch(`${api}/api/runs/${id}/events`)).text();
    expect(events).toContain('"type":"step"');
    const report = await waitFor(id);
    expect(report.status).toBe('completed');
    expect(report.findings.some((f) => f.classification === 'confirmed-defect' && f.requirementId === 'REQ-CART-02')).toBe(true);
    expect(JSON.stringify(report)).not.toContain(DEMO_CREDENTIALS.password);

    const json = await fetch(`${api}/api/runs/${id}/export?format=json`);
    expect(json.headers.get('content-disposition')).toMatch(/attachment; filename="qa-report-/);
    const md = await (await fetch(`${api}/api/runs/${id}/export?format=md`)).text();
    expect(md).toContain('Steps to reproduce');
    const html = await (await fetch(`${api}/api/runs/${id}/export?format=html`)).text();
    expect(html).toContain('data:image/png;base64');
    expect((await fetch(`${api}/api/runs/${id}/export?format=pdf`)).status).toBe(400);

    const shot = report.findings.find((f) => f.screenshot)!.screenshot!;
    const img = await fetch(`${api}/api/runs/${id}/screenshots/${shot}`);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${api}/api/runs/${id}/screenshots/..%2F..%2Freport.json`)).status).toBe(404);

    const list = await (await fetch(`${api}/api/runs`)).json();
    expect(list[0].id).toBe(id);
    expect(list[0].steps).toBeUndefined();
  });

  it('cancels an active run and limits concurrency', async () => {
    const { id } = await (await post('/api/runs', { ...validRun(), maxSteps: 120 })).json();
    expect((await post('/api/runs', validRun())).status).toBe(429);
    expect((await post(`/api/runs/${id}/cancel`, {})).status).toBe(202);
    const report = await waitFor(id);
    expect(['cancelled', 'completed']).toContain(report.status);
    expect((await post(`/api/runs/${id}/cancel`, {})).status).toBe(409);
  });

  it('returns 404 for unknown runs and API paths', async () => {
    expect((await fetch(`${api}/api/runs/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
    expect((await fetch(`${api}/api/nope`)).status).toBe(404);
  });

  it('sends security headers', async () => {
    const res = await fetch(`${api}/api/health`);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('rejects malformed static URLs and sibling-prefix path traversal with 400', async () => {
    const root = tempDir();
    const webDir = path.join(root, 'web');
    const siblingDir = path.join(root, 'web-secret');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(webDir, { recursive: true });
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(path.join(webDir, 'index.html'), '<h1>ok</h1>');
    writeFileSync(path.join(siblingDir, 'secret.txt'), 'top-secret');
    const staticApp = createApp({ dataDir: tempDir(), authorizedTargets: [target], webDir });
    const url = await staticApp.listen(0);
    try {
      const malformed = await fetch(`${url}/%E0%A4%A`);
      expect(malformed.status).toBe(400);
      const traversal = await new Promise<number>((resolve, reject) => {
        const req = http.request(`${url}/..%2Fweb-secret%2Fsecret.txt`, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
      expect(traversal).toBe(400);
    } finally {
      await staticApp.close();
    }
  });
});
