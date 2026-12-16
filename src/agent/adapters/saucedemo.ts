import type { ApplicationAdapter } from './index.ts';

/** Public Sauce Labs demo store. Markup hooks only; no behaviour or defect knowledge. */
export const saucedemo: ApplicationAdapter = {
  id: 'saucedemo',
  origins: ['https://www.saucedemo.com'],
  // Views re-render a few hundred milliseconds after the URL changes.
  settleQuietMs: 700,
  headingSelector: '[data-test="title"], [data-test="inventory-item-name"].large_size',
  item: { container: '[data-test="inventory-item"]', name: '[data-test="inventory-item-name"]', price: '[data-test="inventory-item-price"]' },
  lineItems: {
    row: '.cart_item',
    name: '[data-test="inventory-item-name"]',
    quantity: '[data-test="item-quantity"]',
    price: '[data-test="inventory-item-price"]',
    totals: ['[data-test="subtotal-label"]', '[data-test="tax-label"]', '[data-test="total-label"]'],
  },
  nameAttribute: 'data-test',
  // Listed on the public login page. No passwords here.
  publishedAccounts: Object.fromEntries(
    ['standard_user', 'locked_out_user', 'problem_user', 'performance_glitch_user', 'error_user', 'visual_user'].map((u) => [u, 'Shopper (published test account)']),
  ),
};
