import { expect, test } from '@playwright/test';
import { StorePage, STORE } from './pages/store.page.ts';

/**
 * Tests for the demo store fixture itself (behaviours that are correct in the
 * e2e configuration). These protect the benchmark from fixture regressions.
 */

test('rejects invalid credentials and stays on the login page', async ({ page }) => {
  const s = new StorePage(page);
  await s.login('shopper', 'wrong');
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
  await expect(page).toHaveURL(`${STORE}/login`);
});

test('unauthenticated users are redirected to login', async ({ page }) => {
  await page.goto(`${STORE}/cart`);
  await expect(page).toHaveURL(`${STORE}/login`);
});

test('search is case-insensitive and shows an empty state', async ({ page }) => {
  const s = new StorePage(page);
  await s.login();
  await s.search('mug');
  expect(await s.productNames()).toEqual(['Ceramic Mug', 'Travel Mug']);
  await s.search('zzz');
  await expect(page.getByText('No products found.')).toBeVisible();
});

test('quantity boundaries: 1 and 10 accepted, 0 and 11 rejected', async ({ page }) => {
  const s = new StorePage(page);
  await s.login();
  await s.add('Desk Lamp');
  await s.openCart();
  await s.setQuantity('Desk Lamp', '10');
  await expect(page.getByRole('textbox', { name: 'Quantity for Desk Lamp' })).toHaveValue('10');
  await expect(page.locator('tbody tr td').nth(3)).toHaveText('$347.50');
  for (const bad of ['0', '11', 'abc']) {
    await s.setQuantity('Desk Lamp', bad);
    await expect(page.getByRole('alert')).toContainText('between 1 and 10');
  }
});

test('catalog fits a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const s = new StorePage(page);
  await s.login();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('cart table scrolls inside itself on a phone, even with wider fonts', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const s = new StorePage(page);
  await s.login();
  await s.add('Desk Lamp');
  await s.openCart();
  // Extra spacing stands in for the wider fonts of other platforms.
  await page.addStyleTag({ content: 'body{letter-spacing:4px}' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
