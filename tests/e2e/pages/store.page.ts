import { expect, type Page } from '@playwright/test';

export const STORE = 'http://127.0.0.1:4410';

/** Page object for the demo store (used to test the fixture itself). */
export class StorePage {
  readonly page: Page;
  constructor(page: Page) {
    this.page = page;
  }
  async login(username = 'shopper', password = 'demo-pass-123') {
    await this.page.goto(`${STORE}/login`);
    await this.page.getByLabel('Username').fill(username);
    await this.page.getByLabel('Password').fill(password);
    await this.page.getByRole('button', { name: 'Log in' }).click();
  }
  async search(q: string) {
    await this.page.getByLabel('Search products').fill(q);
    await this.page.getByRole('button', { name: 'Search', exact: true }).click();
  }
  productNames() {
    return this.page.locator('article.product h2').allTextContents();
  }
  async add(name: string) {
    await this.page.getByRole('button', { name: `Add ${name} to cart` }).click();
    await expect(this.page.getByRole('status')).toContainText(`${name} added`);
  }
  async openCart() {
    await this.page.getByRole('link', { name: /^Cart/ }).click();
  }
  async setQuantity(name: string, qty: string) {
    await this.page.getByRole('textbox', { name: `Quantity for ${name}`, exact: true }).fill(qty);
    await this.page.getByRole('button', { name: `Update quantity for ${name}` }).click();
  }
}
