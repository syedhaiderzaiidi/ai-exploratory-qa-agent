import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { tempDir } from '../support/fixtures.ts';
import { finding, run } from '../support/quality-fixtures.ts';

/** Report routes over seeded stored data: no browser is used except by the one PDF test. */

const dataDir = tempDir('qa-api-reports-');
let app: ReturnType<typeof createApp>;
let api: string;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const R = run({}, [finding({ reproductionSteps: ['Open http://127.0.0.1:4410/?password=hunter2', 'Add two items'], actualResult: 'Total shows 114' })]);
const KEY = `run:${R.id}`;

beforeAll(async () => {
  const dir = path.join(dataDir, 'runs', R.id);
  mkdirSync(path.join(dir, 'screenshots'), { recursive: true });
  writeFileSync(path.join(dir, 'report.json'), JSON.stringify(R));
  for (const f of ['f1-before.png', 'f1-after.png']) {
    writeFileSync(path.join(dir, 'screenshots', f), PNG);
    writeFileSync(path.join(dir, f), PNG);
  }
  app = createApp({ dataDir, authorizedTargets: ['http://127.0.0.1:4410'], env: { LIVE_MODE_ENABLED: '0', TEST_PASSWORD: 'hunter2' } });
  api = await app.listen(0);
});

afterAll(async () => {
  await app.close();
});

const url = (type: string, q: Record<string, string>) => `${api}/api/insights/reports/${type}?${new URLSearchParams({ execution: KEY, ...q })}`;

describe('report routes', () => {
  it('serves a defect report as self-contained HTML with embedded before and after pictures', async () => {
    const res = await fetch(url('defect', { defect: 'F-001', format: 'html' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(res.headers.get('content-security-policy')).toMatch(/default-src 'none'/);
    const html = await res.text();
    expect((html.match(/data:image\/png;base64,/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('Total shows 114');
  });

  it('redacts a configured secret and credential-looking URLs from every export', async () => {
    for (const [type, format] of [['defect', 'html'], ['defect', 'md'], ['defect', 'json'], ['execution', 'html'], ['execution', 'md'], ['execution', 'json'], ['jira', 'csv']] as const) {
      const body = await (await fetch(url(type, { defect: 'F-001', format }))).text();
      expect(body, `${type}.${format}`).not.toContain('hunter2');
    }
    const md = await (await fetch(url('defect', { defect: 'F-001', format: 'md' }))).text();
    expect(md).toContain('[REDACTED]');
  });

  it('exports JSON that matches the Markdown for the same defect', async () => {
    const json = (await (await fetch(url('defect', { defect: 'F-001', format: 'json' }))).json()) as { id: string; title: string; severity: { label: string } };
    const md = await (await fetch(url('defect', { defect: 'F-001', format: 'md' }))).text();
    expect(md).toContain(json.title);
    expect(md).toContain(`| Severity | ${json.severity.label} |`);
  });

  it('downloads Markdown and JSON as attachments and Jira CSV with one row per standing defect', async () => {
    const md = await fetch(url('execution', { format: 'md' }));
    expect(md.headers.get('content-disposition')).toMatch(/attachment; filename=".*\.md"/);
    const csv = await (await fetch(url('jira', {}))).text();
    expect(csv.trim().split('\r\n')).toHaveLength(2);
    const accepted = await (await fetch(url('jira', { include: 'accepted' }))).text();
    expect(accepted.trim().split('\r\n').length).toBeGreaterThanOrEqual(1);
  });

  it('serves an executive summary that states it is not a release decision', async () => {
    const html = await (await fetch(url('executive', { format: 'html' }))).text();
    expect(html).toMatch(/This is not a release decision/);
    expect(html).toMatch(/Live exploratory metrics|Benchmark metrics/);
  });

  it('rejects bad requests clearly', async () => {
    expect((await fetch(`${api}/api/insights/reports/defect?execution=nope&format=html`)).status).toBe(400);
    expect((await fetch(url('defect', { format: 'html', defect: 'F-404' }))).status).toBe(404);
    expect((await fetch(url('jira', { format: 'html' }))).status).toBe(400);
    expect((await fetch(url('bogus', {}))).status).toBe(404);
    expect((await fetch(`${api}/api/insights/reports/executive?execution=run:99999999-9999-4999-8999-999999999999&format=html`)).status).toBe(404);
  });

  it('produces a real PDF', async () => {
    const res = await fetch(url('executive', { format: 'pdf' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(2000);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  }, 90_000);
});
