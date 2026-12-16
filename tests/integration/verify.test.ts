import { describe, expect, it } from 'vitest';
import { saucedemo } from '../../src/agent/adapters/saucedemo.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import { runVerification, type VerifyOptions } from '../../src/agent/verify/engine.ts';
import { createDemoStore } from '../../src/demo-store/server.ts';
import { parseDefects } from '../../src/demo-store/defects.ts';
import type { TestResult } from '../../src/shared/hybrid.ts';
import { demoRequirements, runConfig, tempDir } from '../support/fixtures.ts';
import { startSpaShop } from '../support/spa-shop.ts';

/** Integration: the independent Playwright checks, with no model involved. */

const show = (r: TestResult) => `${r.checkId}@${r.path}=${r.outcome}: ${r.actual}`;

async function verifyDemo(defects: string) {
  const store = createDemoStore({ port: 0, defects: parseDefects(defects) });
  const url = await store.listen();
  try {
    const origin = new URL(url).origin;
    const opts: VerifyOptions = { executionId: 'verify-test-0000', authorizedTargets: [origin], sandboxOrigins: [origin], artifactsDir: tempDir() };
    return await runVerification(parseRequirements(demoRequirements()), runConfig(`${url}/`), opts);
  } finally {
    await store.close();
  }
}

async function verifySpa(dead: boolean) {
  const shop = await startSpaShop(false, dead);
  try {
    const origin = new URL(shop.url).origin;
    const requirements = ['REQ-CART-01: A shopper can add any product to the cart and remove it again.', 'REQ-INV-01: The page lists every product.'].join('\n');
    const opts: VerifyOptions = { executionId: 'verify-test-0000', authorizedTargets: [origin], sandboxOrigins: [origin], artifactsDir: tempDir(), adapter: saucedemo, onEvent: (m) => process.env.VERIFY_LOG && process.stdout.write(`${Date.now()} ${m}\n`) };
    return await runVerification(parseRequirements(requirements), runConfig(`${shop.url}/`, { requirements }), opts);
  } finally {
    await shop.close();
  }
}

describe('independent verification', () => {
  it('passes a correct store without a single failure', async () => {
    const { results, notRun } = await verifyDemo('');
    expect(notRun).toEqual([]);
    expect(results.filter((r) => r.outcome === 'fail').map(show)).toEqual([]);
    expect(results.filter((r) => r.outcome === 'inconclusive').map(show)).toEqual([]);
    expect(results.filter((r) => r.outcome === 'pass').length).toBeGreaterThan(10);
    expect(results.every((r) => r.source === 'deterministic' && r.steps.length > 0 && r.expected.length > 0)).toBe(true);
  });

  it('reports seeded behaviour defects, each reproduced in a second fresh session', async () => {
    const { results } = await verifyDemo('cart-total-drops-line,checkout-accepts-invalid-email');
    const failed = results.filter((r) => r.outcome === 'fail');
    expect(failed.map((r) => r.feature).sort(), failed.map(show).join('\n')).toEqual(expect.arrayContaining(['cart.total', 'checkout.email-format']));
    expect(failed.every((r) => r.reproduced === true)).toBe(true);
    expect(JSON.stringify(results)).not.toContain('demo-pass-123');
  });

  it('tells a dead control from a working one by its effect, not by its visibility', async () => {
    const broken = (await verifySpa(true)).results;
    const failed = broken.filter((r) => r.outcome === 'fail');
    const byCheck = Object.fromEntries(failed.map((r) => [r.checkId, r]));
    expect(byCheck['cart.add:listing']?.failedItems, broken.map(show).join('\n')).toEqual(['Gamma Pack']);
    expect(byCheck['cart.remove:listing']?.failedItems).toEqual(['Alpha Mug']);
    expect(byCheck['listing.images']?.failedItems.length).toBe(3);
    expect(byCheck['cart.add:listing']?.evidence.length).toBeGreaterThan(0);

    const working = (await verifySpa(false)).results;
    expect(working.filter((r) => r.outcome === 'fail').map(show)).toEqual([]);
    expect(working.some((r) => r.checkId === 'cart.add:listing' && r.outcome === 'pass')).toBe(true);
    // The fixture has no product pages: that path is blocked, not passed.
    expect(working.find((r) => r.checkId === 'cart.add:detail')?.outcome).toBe('blocked');
  }, 420_000);
});
