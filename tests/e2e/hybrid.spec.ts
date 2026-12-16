import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { DashboardPage } from './pages/dashboard.page.ts';

test.describe.configure({ mode: 'serial' });

const REQUIREMENTS = 'REQ-CART-02: The cart total equals the sum of all line subtotals.\nREQ-CHK-02: Checkout requires a valid email address format.';

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

test('every mode says whether it can consume API credit', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('hybrid');
  const modes = page.getByRole('group', { name: 'Execution mode' });
  await expect(modes.getByRole('radio')).toHaveCount(5);
  await expect(modes.getByText('No API credit')).toHaveCount(2);
  await expect(modes.getByText('API credit with a live model')).toHaveCount(3);
});

test('deterministic verification: results, side-by-side evidence, review and candidates', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('hybrid');
  await d.usePreset(/^Use demo store$/);
  await page.getByLabel('Requirements to verify').fill(REQUIREMENTS);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/hybrid') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Start verification' }).click(),
  ]);
  const { id } = (await response.json()) as { id: string };
  await expect(page.getByRole('heading', { name: `Execution ${id.slice(0, 8)} — completed` })).toBeVisible({ timeout: 80_000 });
  await expect(d.stat('Confirmed unique defects')).toHaveText('2');
  await expect(d.stat('Independent AI findings')).toHaveText('0');
  await expect(d.stat('Verification API cost')).toHaveText('$0.0000');

  await page.getByRole('button', { name: /Compare evidence for REQ-CART-02/ }).click();
  await expect(page.getByRole('heading', { name: 'Independent AI' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Independent Playwright' })).toBeVisible();
  await expect(page.getByText('Not tested.')).toBeVisible();

  const card = page.locator('article.finding').first();
  await expect(card).toContainText('account demo-buyer (Shopper)');
  await card.getByRole('button', { name: /^Reject/ }).click();
  await expect(card).toContainText('not a defect');

  const candidate = page.locator('details', { hasText: 'pending' }).first();
  await candidate.locator('summary').click();
  await expect(candidate.getByRole('button', { name: /^Create test/ })).toBeDisabled();
  await candidate.getByRole('button', { name: /^Approve/ }).click();
  await expect(page.locator('details summary', { hasText: 'approved' })).toHaveCount(1);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('group', { name: 'Export verification report' }).getByRole('link', { name: 'Markdown' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^hybrid-report-.*\.md$/);
  expect(await seriousViolations(page)).toEqual([]);
});

test('the hybrid view fits a 375px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const d = new DashboardPage(page);
  await d.goto('hybrid');
  await expect(d.stat('Confirmed unique defects')).toBeVisible();
  await page.getByRole('button', { name: /Compare evidence for REQ-CART-02/ }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});
