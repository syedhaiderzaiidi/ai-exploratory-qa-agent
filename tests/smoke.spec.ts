import { test, expect } from '@playwright/test';

test('standard user can view the SauceDemo inventory', async ({ page }, info) => {
  await page.goto('https://www.saucedemo.com/');
  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  await page.locator('#user-name').fill('standard_user');
  await page.locator('#password').fill('secret_sauce');
  await page.locator('#login-button').click();
  await expect(page).toHaveURL('https://www.saucedemo.com/inventory.html');
  await expect(page.getByText('Products', { exact: true })).toBeVisible();
  await expect(page.locator('.inventory_item').first()).toBeVisible();
  const path = info.outputPath('inventory.png');
  await page.screenshot({ path, fullPage: true });
  await info.attach('Inventory', { path, contentType: 'image/png' });
});
