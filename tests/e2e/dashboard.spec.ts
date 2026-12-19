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

test('full run: defects appear with evidence, lifecycle, filters and exports', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('new');
  await d.usePreset(/Demo store · full/);
  await d.start();
  await d.waitForRunToFinish();
  await d.openTab('Defects');
  const defects = new DefectsPanel(page);
  await defects.scopeToLatest();
  // Every kind of finding is listed (functional, usability, accessibility), each with its own verification state.
  await expect(defects.rows()).toHaveCount(7);
  await expect(defects.rows().filter({ hasText: /REQ-CART-02/ })).toHaveCount(1);
  await expect(defects.rows().filter({ hasText: /REQ-CHK-02/ })).toHaveCount(1);

  // A deterministic check that failed is reproduced and verified; a usability note is only awaiting a person.
  await expect(defects.rows().filter({ hasText: /Touch target/ }).first()).toContainText('Awaiting human review');
  await defects.rows().filter({ hasText: /REQ-CART-02/ }).click();
  const detail = defects.detail();
  await expect(detail).toContainText('Independent verification');
  await expect(detail).toContainText('Reproduced and verified');
  await expect(detail).toContainText('demo-buyer');
  await expect(detail.getByRole('heading', { name: 'Steps to reproduce' })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Expected' })).toBeVisible();
  await expect(detail).not.toContainText('demo-pass-123');
  await expect(detail.getByRole('button', { name: /^Enlarge screenshot/ }).first()).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Accept as defect' })).toBeVisible();

  await defects.search('CHK-02');
  await expect(defects.rows()).toHaveCount(1);
  await defects.search('');
  await expect(defects.rows()).toHaveCount(7);
  await defects.toggleSeverity('Critical');
  await expect(defects.rows()).toHaveCount(1);

  // Reports are plain links; a defect report is a real download.
  await detail.getByText('Export defect').click();
  const [download] = await Promise.all([page.waitForEvent('download'), detail.getByRole('link', { name: 'Markdown' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.md$/);
});

test('a human decision changes the lifecycle and is kept with its timing', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('defects');
  const defects = new DefectsPanel(page);
  await defects.scopeToLatest();
  await defects.rows().filter({ hasText: /REQ-CHK-02/ }).click();
  await defects.detail().getByRole('button', { name: 'Accept as defect' }).click();
  await expect(defects.detail()).toContainText('Review history');
  await expect(defects.detail()).toContainText(/Human-accepted|approve/i);
});

test('overview shows the trust verdict as agent reliability, not release approval', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('overview');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText(/Not a release decision/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Agent reliability' })).toBeVisible();
  // No ground truth for this application: detection and precision are Unavailable, never zero.
  await expect(page.getByText('Unavailable').first()).toBeVisible();
});

test('coverage and cost analytics render from stored runs', async ({ page }) => {
  const d = new DashboardPage(page);
  await d.goto('coverage');
  await expect(page.getByRole('heading', { name: /^Coverage/ }).first()).toBeVisible();
  await d.goto('cost');
  await expect(page.getByRole('heading', { name: /^Cost/ }).first()).toBeVisible();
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
  await expect(page.getByRole('table').first()).toBeVisible();
  const rows = page.locator('table.data').first().locator('tbody tr');
  const before = await rows.count();
  expect(before).toBeGreaterThan(0);
  // Filters narrow the list and can be undone.
  await page.getByLabel('Kind').selectOption('hybrid');
  await expect(page.getByText(/No execution matches/)).toBeVisible();
  await page.getByLabel('Kind').selectOption('all');
  await expect(rows).toHaveCount(before);
});

for (const view of ['overview', 'history', 'defects', 'coverage', 'cost', 'new', 'live', 'results'] as const) {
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
  await expect(page.locator('button.defect-row').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  // Both views are long, so the browser cannot clamp the old position back to 0 on its own.
  await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('link', { name: /^Run details/ }).evaluate((a: HTMLElement) => a.click());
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

for (const [width, name] of [[375, 'phone'], [820, 'tablet']] as const) {
  for (const view of ['overview', 'history', 'defects', 'coverage', 'cost'] as const) {
    test(`responsive: ${view} fits a ${name} (${width}px) viewport without sideways scrolling`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const d = new DashboardPage(page);
      await d.goto(view);
      await page.waitForLoadState('networkidle');
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(over, `${view} is ${over}px wider than the screen`).toBeLessThanOrEqual(1);
    });
  }
}

test('responsive: defect filters and the detail panel work on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const d = new DashboardPage(page);
  await d.goto('defects');
  const defects = new DefectsPanel(page);
  await expect(defects.rows().first()).toBeVisible();
  const all = await defects.rows().count();
  await defects.toggleSeverity('Critical');
  expect(await defects.rows().count()).toBeLessThan(all);
  await defects.rows().first().click();
  await expect(defects.detail()).toBeVisible();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(1);
});
