/**
 * Capture README screenshots from a real run of the built dashboard.
 *
 *   npm run build && node scripts/capture-screenshots.ts
 *
 * Starts the seeded demo store and the dashboard on spare loopback ports, starts a
 * full deterministic run through the UI, and saves each view to docs/screenshots/.
 * Nothing is staged: the images come from the run that just happened.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const DASH = 'http://127.0.0.1:4600';
const STORE = 'http://127.0.0.1:4610';
const out = path.join('docs', 'screenshots');
mkdirSync(out, { recursive: true });

const app = spawn(process.execPath, ['scripts/start.ts'], {
  env: {
    ...process.env,
    PORT: '4600',
    DEMO_PORT: '4610',
    DATA_DIR: path.join('test-results', 'screenshots-data'),
    DEMO_DEFECTS: 'all',
    AUTHORIZED_TARGETS: STORE,
    SANDBOX_TARGETS: STORE,
    LIVE_MODE_ENABLED: '0',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});

async function waitUp(url: string) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timeout ${url}`);
}

const browser = await chromium.launch();
try {
  await waitUp(`${DASH}/api/health`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
  await page.goto(`${DASH}/#new`);
  await page.getByRole('button', { name: 'Demo store · full (120 steps)' }).click();
  await page.screenshot({ path: path.join(out, '01-new-execution.png') });

  await page.getByRole('button', { name: 'Start test execution' }).click();
  await page.waitForTimeout(1800);
  await page.screenshot({ path: path.join(out, '02-live-execution.png') });

  await page.getByText(/^completed$/).first().waitFor({ timeout: 240_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, '03-live-finished.png') });

  await page.getByRole('link', { name: /^Run details/ }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, '04-results.png'), fullPage: true });

  await page.getByRole('link', { name: /^Defects/ }).click();
  await page.waitForTimeout(500);
  const cartRow = page.locator('button.defect-row', { hasText: /Cart total/ }).first();
  if (await cartRow.count()) {
    await cartRow.click();
    await page.waitForTimeout(300);
  }
  await page.screenshot({ path: path.join(out, '05-defects.png') });

  await page.getByRole('link', { name: /^Execution history/ }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, '06-history.png') });

  await page.getByRole('link', { name: /^Hybrid verification/ }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, '09-hybrid-report.png') });

  // Exported HTML bug report for the run.
  const runs = (await (await fetch(`${DASH}/api/runs`)).json()) as Array<{ id: string }>;
  const id = runs[0]!.id;
  const report = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  // The export is served as a download; render its HTML directly.
  await report.setContent(await (await fetch(`${DASH}/api/runs/${id}/export?format=html`)).text());
  await report.screenshot({ path: path.join(out, '07-html-report.png') });

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await mobile.goto(`${DASH}/#defects`);
  await mobile.waitForTimeout(600);
  await mobile.screenshot({ path: path.join(out, '08-mobile-defects.png') });
  console.log(`Saved screenshots to ${out}`);
} finally {
  await browser.close();
  app.kill();
}
