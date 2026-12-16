import { describe, expect, it } from 'vitest';
import { controlItem, deriveCriteria, pageKind } from '../../src/agent/hybrid/criteria.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import { runVerification } from '../../src/agent/verify/engine.ts';
import { runConfig, tempDir } from '../support/fixtures.ts';
import { startHashShop } from '../support/hash-shop.ts';

/** Integration: reading and driving a shop that has no adapter, tables or list-page add buttons. */

const REQUIREMENTS = [
  'REQ-SHOP-01: The shop lists every tea with its name and price.',
  'REQ-CART-01: Adding a tea puts exactly that tea in the basket.',
  'REQ-CART-02: The basket total equals the sum of all line subtotals.',
  'REQ-CART-03: The basket keeps its contents after a reload.',
  'REQ-CHK-01: Checkout requires first name and city.',
  'REQ-SRCH-01: Searching shows only the matching teas.',
  'REQ-CHK-02: The order summary shows the same teas, quantities and total.',
  'REQ-ORD-01: Placing the order shows a confirmation and empties the basket.',
].join('\n');

async function verify(bugs: boolean) {
  const shop = await startHashShop(bugs);
  try {
    const origin = new URL(shop.url).origin;
    const { results } = await runVerification(parseRequirements(REQUIREMENTS), runConfig(`${shop.url}/`, { requirements: REQUIREMENTS, credentials: undefined }), {
      executionId: 'compat00-0000-4000-8000-000000000000',
      authorizedTargets: [origin],
      sandboxOrigins: [origin],
      artifactsDir: tempDir(),
    });
    return new Map(results.map((r) => [r.checkId + (r.path === 'detail' ? '@detail' : ''), r]));
  } finally {
    await shop.close();
  }
}

describe('generic compatibility', () => {
  it('reads cards and basket lines, adds from item pages and sees inline errors', async () => {
    const results = await verify(false);
    for (const id of ['listing.completeness', 'cart.add:detail@detail', 'cart.total', 'cart.persistence', 'checkout.required-fields:first name', 'checkout.required-fields:city', 'checkout.accepts-valid', 'search.match', 'checkout.totals', 'order.confirmation']) {
      expect(results.get(id)?.outcome, `${id}: ${results.get(id)?.actual}`).toBe('pass');
    }
    expect(results.get('cart.total')?.testData).toBe('one item added twice');
  }, 240_000);

  it('still fails a wrong basket total, in the page currency', async () => {
    const results = await verify(true);
    expect(results.get('cart.total')).toMatchObject({ outcome: 'fail', reproduced: true });
    expect(results.get('cart.total')?.actual).toContain('€');
  }, 240_000);

  it('recognises hash routes, "bag" wording and account forms', () => {
    expect(pageKind('https://x.test/#/cart')).toBe('cart');
    expect(pageKind('https://x.test/#/product/blue-mug')).toBe('detail');
    expect(controlItem('Add to bag (Blue Mug)')).toEqual({ action: 'add', item: 'Blue Mug' });
    expect(controlItem('Add to bag')).toBeUndefined();
    const criteria = deriveCriteria(parseRequirements('REQ-ACC-01: Creating an account requires a valid email and a password; invalid values are refused.\nREQ-NEWS-01: The newsletter form refuses a malformed email address.'));
    expect(criteria.map((c) => c.feature)).toEqual(['other', 'other']);
  });
});
