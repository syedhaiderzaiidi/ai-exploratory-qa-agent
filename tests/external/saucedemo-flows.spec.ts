/**
 * External smoke coverage for the public SauceDemo practice site (opt-in).
 * Run with `npm run test:smoke:external`. Not part of CI.
 *
 * Uses only the accounts SauceDemo publishes on its own login page. Each test
 * records expected vs actual as annotations and attaches a screenshot.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const BASE = 'https://www.saucedemo.com';
const USER = process.env.SAUCE_USERNAME || 'standard_user';
const PASS = process.env.SAUCE_PASSWORD || 'secret_sauce';

async function login(page: Page) {
  await page.goto(`${BASE}/`);
  await page.getByTestId('username').fill(USER);
  await page.getByTestId('password').fill(PASS);
  await page.getByTestId('login-button').click();
  await expect(page.getByTestId('inventory-list')).toBeVisible();
}

async function record(info: TestInfo, page: Page, expected: string, actual: string) {
  info.annotations.push({ type: 'expected', description: expected }, { type: 'actual', description: actual });
  const file = info.outputPath('evidence.png');
  await page.screenshot({ path: file, fullPage: true });
  await info.attach('evidence', { path: file, contentType: 'image/png' });
}

const money = (s: string) => Math.round(Number(s.replace(/[^0-9.]/g, '')) * 100);
const names = (page: Page) => page.getByTestId('inventory-item-name').allTextContents();
const prices = async (page: Page) => (await page.getByTestId('inventory-item-price').allTextContents()).map(money);
const add = (page: Page, n: number) => page.locator('[data-test^="add-to-cart"]').nth(n).click();

async function openCheckout(page: Page) {
  await page.getByTestId('shopping-cart-link').click();
  await page.getByTestId('checkout').click();
  await expect(page.getByTestId('firstName')).toBeVisible();
}

async function fillCustomer(page: Page) {
  await page.getByTestId('firstName').fill('Test');
  await page.getByTestId('lastName').fill('Customer');
  await page.getByTestId('postalCode').fill('12345');
  await page.getByTestId('continue').click();
}

test('valid login reaches the product inventory', async ({ page }, info) => {
  await login(page);
  await expect(page).toHaveURL(`${BASE}/inventory.html`);
  const count = await page.getByTestId('inventory-item').count();
  expect(count).toBeGreaterThan(0);
  await record(info, page, 'Products page with at least one product', `${count} products at /inventory.html`);
});

test('invalid password is rejected', async ({ page }, info) => {
  await page.goto(`${BASE}/`);
  await page.getByTestId('username').fill(USER);
  await page.getByTestId('password').fill('not-the-password');
  await page.getByTestId('login-button').click();
  const error = page.getByTestId('error');
  await expect(error).toBeVisible();
  await record(info, page, 'Error message, still on the login page', (await error.textContent()) ?? '');
});

test('product details match the inventory listing', async ({ page }, info) => {
  await login(page);
  const name = (await names(page))[0]!;
  const price = (await prices(page))[0]!;
  await page.getByTestId('inventory-item-name').first().click();
  await expect(page.getByTestId('back-to-products')).toBeVisible();
  await expect(page.getByTestId('inventory-item-name')).toHaveText(name);
  expect((await prices(page))[0]).toBe(price);
  await record(info, page, `Details show "${name}" at ${price} cents`, 'Name and price match');
});

for (const [value, label] of [
  ['az', 'name A to Z'],
  ['za', 'name Z to A'],
  ['lohi', 'price low to high'],
  ['hilo', 'price high to low'],
] as const) {
  test(`sorting by ${label} orders the inventory`, async ({ page }, info) => {
    await login(page);
    await page.getByTestId('product-sort-container').selectOption(value);
    const byName = value === 'az' || value === 'za';
    const sorted = async () => {
      const got: Array<string | number> = byName ? await names(page) : await prices(page);
      const want = [...got].sort((a, b) => (typeof a === 'number' ? a - (b as number) : a.localeCompare(b as string)));
      if (value === 'za' || value === 'hilo') want.reverse();
      return JSON.stringify(got) === JSON.stringify(want);
    };
    await expect.poll(sorted).toBe(true);
    await record(info, page, `Products ordered by ${label}`, (byName ? await names(page) : await prices(page)).join(', '));
  });
}

test('adding and removing products updates the cart', async ({ page }, info) => {
  await login(page);
  await add(page, 0);
  await add(page, 0);
  await page.getByTestId('shopping-cart-link').click();
  await expect(page.getByTestId('remove-sauce-labs-backpack')).toBeVisible();
  const before = await names(page);
  expect(before).toHaveLength(2);
  await page.getByTestId('remove-sauce-labs-backpack').click();
  await expect(page.getByTestId('inventory-item-name')).toHaveCount(1);
  await record(info, page, 'One of two products remains after removal', `${before.length} then ${(await names(page)).length}`);
});

test('cart contents persist across navigation and reload', async ({ page }, info) => {
  await login(page);
  await add(page, 0);
  await page.getByTestId('shopping-cart-link').click();
  await expect(page.getByTestId('continue-shopping')).toBeVisible();
  const first = await names(page);
  await page.getByTestId('continue-shopping').click();
  await page.getByTestId('shopping-cart-link').click();
  await expect(page.getByTestId('continue-shopping')).toBeVisible();
  expect(await names(page)).toEqual(first);
  await page.reload();
  await expect(page.getByTestId('inventory-item-name')).toHaveText(first);
  await record(info, page, `Cart still holds ${first.join(', ')}`, (await names(page)).join(', '));
});

test('checkout requires first name, last name and postal code', async ({ page }, info) => {
  await login(page);
  await add(page, 0);
  await openCheckout(page);
  const seen: string[] = [];
  for (const missing of ['firstName', 'lastName', 'postalCode']) {
    for (const field of ['firstName', 'lastName', 'postalCode']) await page.getByTestId(field).fill(field === missing ? '' : 'x1');
    await page.getByTestId('continue').click();
    await expect(page.getByTestId('error')).toBeVisible();
    seen.push((await page.getByTestId('error').textContent()) ?? '');
    await expect(page).toHaveURL(`${BASE}/checkout-step-one.html`);
  }
  await record(info, page, 'Each missing field is rejected with an error', seen.join(' | '));
});

test('order summary totals add up and the order is confirmed', async ({ page }, info) => {
  await login(page);
  await add(page, 0);
  await add(page, 0);
  await openCheckout(page);
  await fillCustomer(page);
  await expect(page.getByTestId('total-label')).toBeVisible();
  const items = (await prices(page)).reduce((a, b) => a + b, 0);
  const subtotal = money((await page.getByTestId('subtotal-label').textContent())!);
  const tax = money((await page.getByTestId('tax-label').textContent())!);
  const total = money((await page.getByTestId('total-label').textContent())!);
  expect(subtotal).toBe(items);
  expect(total).toBe(subtotal + tax);
  await record(info, page, `Item total ${items}, total = item total + tax (cents)`, `item total ${subtotal}, tax ${tax}, total ${total}`);
  await page.getByTestId('finish').click();
  await expect(page.getByTestId('complete-header')).toHaveText('Thank you for your order!');
});

test('logout ends the session', async ({ page }, info) => {
  await login(page);
  await page.getByRole('button', { name: 'Open Menu' }).click();
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(page.getByTestId('login-button')).toBeVisible();
  await page.goto(`${BASE}/inventory.html`);
  const error = page.getByTestId('error');
  await expect(error).toBeVisible();
  await record(info, page, 'Protected page refused after logout', (await error.textContent()) ?? '');
});

/** Not a pass/fail requirement: records what the browser reports on first load and on a deep link. */
test('records console errors and deep-link HTTP status', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await login(page);
  const response = await page.goto(`${BASE}/inventory.html`);
  await record(info, page, 'Informational', `deep link HTTP ${response?.status()}; console: ${[...new Set(errors)].join(' | ') || 'none'}`);
});
