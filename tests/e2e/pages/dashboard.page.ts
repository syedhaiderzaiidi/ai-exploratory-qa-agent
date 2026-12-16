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

  async goto(view: 'new' | 'live' | 'results' | 'defects' | 'history' | 'hybrid' = 'new') {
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
    await expect(this.page.getByRole('heading', { name: 'Live execution' })).toBeVisible();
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
  findings() {
    return this.page.locator('article.finding');
  }
  async search(text: string) {
    await this.page.getByLabel('Search findings').fill(text);
  }
  async toggleSeverity(name: string) {
    await this.page.getByRole('group', { name: 'Severity' }).getByLabel(name).click();
  }
}
