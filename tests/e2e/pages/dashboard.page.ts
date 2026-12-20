import { expect, type Locator, type Page } from '@playwright/test';

export class DashboardPage {
  readonly page: Page;
  readonly startButton: Locator;
  readonly stopButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.startButton = page.getByRole('button', { name: 'Start test execution' });
    this.stopButton = page.getByRole('button', { name: 'Stop run' });
  }

  async goto(view: 'new' | 'live' | 'results' | 'defects' | 'history' | 'hybrid' | 'overview' | 'coverage' | 'cost' = 'new') {
    await this.page.goto(`/#${view}`);
    await expect(this.page.getByRole('navigation', { name: 'Dashboard sections' })).toBeVisible();
  }

  tab(name: string) {
    return this.page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('link', { name: new RegExp(`^${name}`) });
  }

  async openTab(name: string) {
    await this.tab(name).click();
    await expect(this.tab(name)).toHaveAttribute('aria-current', 'page');
  }

  async usePreset(name: RegExp) {
    await this.page.getByRole('button', { name }).click();
  }

  async setMaxSteps(n: number) {
    await this.page.getByLabel('Maximum steps').fill(String(n));
  }

  async start() {
    await this.startButton.click();
    // Starting launches a browser against the target; give a busy machine time before calling it a failure.
    await expect(this.page.getByRole('heading', { name: 'Live execution' })).toBeVisible({ timeout: 30_000 });
  }

  stat(label: string) {
    return this.page.locator('.stat', { has: this.page.locator('.label', { hasText: new RegExp(`^${label}$`) }) }).locator('.value');
  }

  async waitForRunToFinish() {
    // Wait for a terminal status, not just the button: slow machines can render before the run starts.
    await expect(this.stat('Status')).toHaveText(/^(completed|failed|blocked|cancelled|interrupted)$/, { timeout: 80_000 });
    await expect(this.page.getByRole('button', { name: 'View results' })).toBeVisible();
  }
}

export class DefectsPanel {
  readonly page: Page;
  constructor(page: Page) {
    this.page = page;
  }
  /** The newest execution only, so earlier runs stored in the data folder do not change the counts. */
  async scopeToLatest() {
    const picker = this.page.getByLabel('Scope');
    await expect(picker.locator('option')).not.toHaveCount(1);
    await Promise.all([
      this.page.waitForResponse((r) => r.url().includes('/api/insights/defects?execution=') && r.status() === 200),
      picker.selectOption({ index: 1 }),
    ]);
  }
  rows() {
    return this.page.locator('button.defect-row');
  }
  detail() {
    return this.page.locator('.detail-panel');
  }
  async search(text: string) {
    await this.page.getByLabel(/^Search title/).fill(text);
  }
  async toggleSeverity(name: string) {
    await this.page.getByRole('group', { name: 'Severity' }).getByLabel(new RegExp(`^${name}`)).click();
  }
}
