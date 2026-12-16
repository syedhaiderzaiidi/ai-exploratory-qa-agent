import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { DashboardPage, DefectsPanel } from './pages/dashboard.page.ts';

test.describe.configure({ mode: 'serial' });

test('quick run: starts from the dashboard, shows live progress and results', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('new');
  await d.usePreset(/Demo store · quick/);
  await expect(page.getByLabel('Maximum steps')).toHaveValue('20');
  await expect(page.getByLabel('Maximum API budget (USD)')).toHaveValue('0');
  await d.start();
  await expect(d.stat('Provider')).toHaveText('Deterministic harness (no AI)');
  await expect(d.stat('Estimated API cost')).toHaveText('$0.00 (no AI)');
  await expect(page.locator('ol.steps li').first()).toBeVisible();
  await d.waitForRunToFinish();
  await page.getByRole('button', { name: 'View results' }).click();
  await expect(page.getByRole('heading', { name: 'Test results' })).toBeVisible();
  await expect(d.stat('Scenarios attempted')).not.toHaveText('0');
  await expect(page.getByRole('heading', { name: 'Requirements coverage' })).toBeVisible();
});

test('full run: confirmed defects appear with evidence, filters and exports', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('new');
  await d.usePreset(/Demo store · full/);
  await d.start();
  await d.waitForRunToFinish();
  await d.openTab('Defects');
  const defects = new DefectsPanel(page);
  await expect(defects.findings()).toHaveCount(2);
  await expect(page.getByRole('heading', { name: /REQ-CART-02: Cart total does not equal/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /REQ-CHK-02: Invalid input was accepted/ })).toBeVisible();
  await expect(page.getByRole('img', { name: /Evidence screenshot/ }).first()).toBeVisible();

  // Each report stands on its own: account, preconditions, plain steps and before/after pictures.
  const card = defects.findings().first();
  await expect(card).toContainText('Test account: demo-buyer — Shopper');
  await card.getByText(/^Reproduction steps/).click();
  await expect(card.getByRole('heading', { name: 'Preconditions' })).toBeVisible();
  await expect(card).toContainText('Type the password of test account "demo-buyer"');
  await expect(card).not.toContainText('demo-pass-123');
  await card.getByText(/^Before and after screenshots/).click();
  await expect(card.getByRole('img', { name: /^Before step/ }).first()).toBeVisible();

  await defects.search('CHK-02');
  await expect(defects.findings()).toHaveCount(1);
  await defects.search('');
  await defects.toggleSeverity('critical');
  await expect(defects.findings()).toHaveCount(1);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export Markdown' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^qa-report-.*\.md$/);
});

test('live mode is shown as blocked and is refused without substitution', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('new');
  await d.usePreset(/Demo store · quick/);
  await page.getByLabel(/Anthropic Claude \(live\)/).check();
  await expect(page.getByText('Live mode is blocked.')).toBeVisible();
  await page.getByLabel('Maximum API budget (USD)').fill('1');
  await d.startButton.click();
  await expect(page.getByRole('alert')).toContainText('No run was started and no mock result was substituted');
});

test('history lists previous executions with duration and API usage', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('history');
  await expect(page.getByRole('heading', { name: 'Execution history' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Open run/ }).first()).toBeVisible();
  await expect(d.stat('Actual live API spend')).toHaveText('$0.0000');
});

for (const view of ['new', 'live', 'results', 'defects', 'history'] as const) {
  test(`accessibility: ${view} view has no serious or critical axe violations`, async ({ page }) => {
    const d = new DashboardPage(page);
    await d.goto(view);
    await page.waitForLoadState('networkidle');
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
}

test('switching views scrolls to the top and moves focus to the new view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const d = new DashboardPage(page);
  await d.goto('defects');
  await expect(page.locator('article.finding').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  // Both views are long, so the browser cannot clamp the old position back to 0 on its own.
  await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('link', { name: /^Test results/ }).evaluate((a: HTMLElement) => a.click());
  await expect(page.getByRole('heading', { name: 'Requirements coverage' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator('main#main')).toBeFocused();
});

test('responsive: dashboard fits a 375px viewport and is keyboard navigable', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const d = new DashboardPage(page);
  await d.goto('new');
  const { overflow, offenders } = await page.evaluate(() => {
    // Report the elements that stick out, so a failure says what to fix.
    const offenders = Array.from(document.querySelectorAll('body *'))
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      .filter((el) => !el.parentElement || el.parentElement.getBoundingClientRect().right <= window.innerWidth + 1)
      .slice(0, 8)
      .map((el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String((el as HTMLElement).className)} right=${Math.round(el.getBoundingClientRect().right)}`);
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, offenders };
  });
  expect(overflow, `horizontal overflow caused by: ${offenders.join(' | ')}`).toBeLessThanOrEqual(1);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
});
