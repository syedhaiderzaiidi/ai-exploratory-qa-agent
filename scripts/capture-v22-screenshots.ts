/**
 * Captures dashboard and report screenshots for the V2.2 handoff from a running dashboard.
 *   node scripts/capture-v22-screenshots.ts --url http://127.0.0.1:4391 --out docs/v2.2/screenshots --prefix after
 *   node scripts/capture-v22-screenshots.ts --url http://127.0.0.1:4392 --legacy --prefix before   (a V2.1 dashboard)
 * Reads only; it starts no execution and spends nothing.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:4391' },
    out: { type: 'string', default: 'docs/v2.2/screenshots' },
    prefix: { type: 'string', default: 'after' },
    legacy: { type: 'boolean', default: false },
    execution: { type: 'string', default: 'v2.1-ponto-exec3' },
    /** Select the execution by the start of its key (for example run:4d97b55d) instead of its label. */
    key: { type: 'string' },
  },
});
mkdirSync(values.out!, { recursive: true });
/** Full pages can be very long (a report with 100 defects); keep the first screens, which is what a reader sees. */
const MAX_HEIGHT = 2200;
async function shot(page: Page, name: string, full = true) {
  const file = path.join(values.out!, `${values.prefix}-${name}.png`);
  if (!full) return page.screenshot({ path: file });
  const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
  return page.screenshot({ path: file, fullPage: true, clip: { x: 0, y: 0, width: Math.min(size.w, 1440), height: Math.min(size.h, MAX_HEIGHT) } });
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const base = values.url!;
const settle = async () => {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
};

if (values.legacy) {
  const runs = (await (await fetch(`${base}/api/runs`)).json()) as Array<{ id: string; findingCounts: Record<string, number> }>;
  const hybrids = (await (await fetch(`${base}/api/hybrid`)).json()) as Array<{ id: string; label?: string }>;
  const hy = hybrids.find((h) => h.label === values.execution) ?? hybrids[0]!;
  const detail = (await (await fetch(`${base}/api/hybrid/${hy.id}`)).json()) as { report: { sources: Array<{ role: string; executionId: string }> } };
  const aiRun = detail.report.sources.find((s) => s.role === 'ai')?.executionId ?? runs[0]!.id;
  await page.goto(`${base}/#history`);
  await settle();
  await shot(page, 'history');
  await page.locator('tr', { hasText: aiRun.slice(0, 8) }).getByRole('button', { name: /Open run/ }).click();
  await settle();
  await shot(page, 'results');
  await page.goto(`${base}/#defects`);
  await settle();
  await shot(page, 'defects');
  // V2.1 exports are self-contained HTML served as downloads, so render the text directly.
  await page.setContent(await (await fetch(`${base}/api/hybrid/${hy.id}/export?format=html`)).text());
  await page.waitForTimeout(400);
  await shot(page, 'report-hybrid');
  await page.setContent(await (await fetch(`${base}/api/runs/${aiRun}/export?format=html`)).text());
  await page.waitForTimeout(400);
  await shot(page, 'report-run');
} else {
  const o = (await (await fetch(`${base}/api/insights/overview`)).json()) as { executions: Array<{ key: string; label: string | null; kind: string }> };
  const ex = (values.key ? o.executions.find((e) => e.key.startsWith(values.key!)) : o.executions.find((e) => e.label === values.execution)) ?? o.executions[0]!;
  /** Views that have an execution picker show the chosen execution. */
  const pick = async () => {
    const picker = page.locator('label.picker select, label.field:has(> span:text-is("Execution")) select');
    if (await picker.count()) {
      await picker.first().selectOption(ex.key);
      await settle();
    }
  };
  for (const view of ['overview', 'history', 'coverage', 'cost']) {
    await page.goto(`${base}/#${view}`);
    await settle();
    await pick();
    await shot(page, view);
  }
  await page.goto(`${base}/#defects`);
  await settle();
  await shot(page, 'defects', false);
  const rows = page.locator('.defect-row');
  const preferred = rows.filter({ hasText: /Cart total/ }).first();
  await ((await preferred.count()) ? preferred : rows.first()).click();
  await page.waitForTimeout(300);
  await shot(page, 'defect-detail', false);
  const dl = (await (await fetch(`${base}/api/insights/defects?execution=${encodeURIComponent(ex.key)}`)).json()) as { records: Array<{ id: string; evidence: unknown[]; state: string; severity?: string }> };
  const d = dl.records.find((r) => r.evidence.length && r.severity === 'critical') ?? dl.records.find((r) => r.evidence.length)!;
  const q = (t: string, f: string, extra = '') => `${base}/api/insights/reports/${t}?execution=${encodeURIComponent(ex.key)}&format=${f}${extra}`;
  await page.goto(q('defect', 'html', `&defect=${d.id}`));
  await settle();
  await shot(page, 'report-defect');
  await page.goto(q('executive', 'html'));
  await settle();
  await shot(page, 'report-executive');
  await page.goto(q('execution', 'html'));
  await settle();
  await shot(page, 'report-execution');
  // Responsive
  for (const [name, w, h] of [['tablet', 820, 1100], ['phone', 390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const view of ['overview', 'defects']) {
      await page.goto(`${base}/#${view}`);
      await settle();
      await page.screenshot({ path: path.join(values.out!, `${values.prefix}-${view}-${name}.png`), fullPage: false });
    }
  }
}
await browser.close();
console.log(`Saved screenshots with prefix "${values.prefix}" to ${values.out}`);
