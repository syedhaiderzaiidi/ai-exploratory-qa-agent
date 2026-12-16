import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { saucedemo } from '../../src/agent/adapters/saucedemo.ts';
import { executeRun } from '../../src/agent/runner.ts';
import { toHtml, toJson, toMarkdown } from '../../src/agent/reporting.ts';
import { RecordedProvider } from '../../src/agent/providers/recorded.ts';
import type { DecisionContext } from '../../src/agent/providers/types.ts';
import { DEMO_CREDENTIALS, ScriptedProvider, finishAction, runConfig, tempDir } from '../support/fixtures.ts';
import { startSpaShop } from '../support/spa-shop.ts';

/** Integration: the application adapter against an offline client-rendered shop. */

const ref = (ctx: DecisionContext, name: RegExp) => {
  const found = ctx.observation.elements.find((e) => name.test(e.name));
  if (!found) throw new Error(`No element ${name} in ${ctx.observation.elements.map((e) => e.name).join(' / ')}`);
  return found.ref;
};
const click = (name: RegExp) => (ctx: DecisionContext) => ({ type: 'click' as const, ref: ref(ctx, name), rationale: 'click' });
const fill = (name: RegExp, value: string) => (ctx: DecisionContext) => ({ type: 'fill' as const, ref: ref(ctx, name), value, rationale: 'fill' });
const check = (checkType: 'text_visible' | 'text_absent' | 'list_order' | 'total_equals_sum', text?: string) => ({
  type: 'check' as const,
  checkType,
  requirementId: `REQ-${checkType.replace(/_/g, '-').toUpperCase()}`,
  params: { text },
  rationale: 'verify',
});

/** Tags each action with a scenario, so setup and verdict fall in different ones. */
const inScenario = (id: string, steps: ReturnType<typeof click>[]) =>
  steps.map((step) => (ctx: DecisionContext) => ({ ...step(ctx), scenarioId: id }));

const script = () => [
  fill(/^Username$/, '{{username}}'),
  fill(/^Password$/, '{{password}}'),
  click(/^Login$/),
  check('text_visible', 'Products'),
  fill(/^sort$/, 'lohi'),
  check('list_order', 'price_asc'),
  ...inScenario('S-CART', [click(/^Add to cart \(Beta Lamp\)$/), click(/^Add to cart \(Gamma Pack\)$/)]),
  click(/^Cart, 2 items$/),
  click(/^Remove \(Beta Lamp\)$/),
  check('text_absent', 'Beta Lamp'),
  click(/^Checkout$/),
  { ...check('total_equals_sum'), scenarioId: 'S-TOTAL' },
  finishAction,
];

async function run(bugs: boolean) {
  const shop = await startSpaShop(bugs);
  try {
    const origin = new URL(shop.url).origin;
    const requirements = ['TEXT-VISIBLE', 'LIST-ORDER', 'TEXT-ABSENT', 'TOTAL-EQUALS-SUM'].map((id) => `REQ-${id}: The shop behaves correctly.`).join('\n');
    const provider = new ScriptedProvider(script());
    const dir = path.join(tempDir(), 'shots');
    const report = await executeRun('99999999-9999-4999-8999-999999999999', runConfig(`${shop.url}/`, { requirements, maxSteps: 20 }), {
      provider,
      adapter: saucedemo,
      authorizedTargets: [origin],
      sandboxOrigins: [origin],
      artifactsDir: dir,
    });
    return { report, provider, dir };
  } finally {
    await shop.close();
  }
}

describe('application adapter', () => {
  it('reads a client-rendered shop: delayed views, dropdown, repeated buttons, non-table cart', async () => {
    const { report, provider } = await run(false);
    expect(report.error).toBeUndefined();
    expect(report.steps.filter((s) => s.outcome !== 'ok')).toEqual([]);
    expect(report.checks.map((c) => c.status)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(report.summary.confirmedDefects).toBe(0);
    expect(report.environment.adapter).toBe('saucedemo');
    const listing = provider.seen.map((c) => c.observation).find((o) => o.listItems.length === 3)!;
    expect(listing.listPrices).toEqual(['$15.00', '$9.00', '$25.00']);
    expect(listing.headings).toContain('Products');
  });

  it('confirms wrong sorting and a wrong total, reproducing both in a fresh session', async () => {
    const { report } = await run(true);
    const confirmed = report.findings.filter((f) => f.classification === 'confirmed-defect');
    expect(confirmed.map((f) => f.checkType).sort()).toEqual(['list_order', 'total_equals_sum']);
    expect(confirmed.every((f) => f.verificationStatus === 'reproduced')).toBe(true);
    // Setup done under an earlier scenario is still part of the written reproduction steps.
    const total = confirmed.find((f) => f.checkType === 'total_equals_sum')!;
    expect(total.reproductionSteps.join(' | ')).toMatch(/Login.*Add to cart" for the item "Beta Lamp.*Checkout.*Verify: the totals equal/);
    expect(total.reproductionSteps.filter((s) => s.startsWith('Verify:'))).toHaveLength(1);
  });
});

describe('control sweep', () => {
  it('finds dead add and remove buttons and a shared picture the model never tried, with steps and screenshots', async () => {
    const shop = await startSpaShop(false, true);
    try {
      const origin = new URL(shop.url).origin;
      const report = await executeRun('99999999-9999-4999-8999-999999999996', runConfig(`${shop.url}/`, { requirements: 'REQ-CART-01: A shopper can add products to the cart and remove them.', maxSteps: 10 }), {
        provider: new ScriptedProvider([fill(/^Username$/, '{{username}}'), fill(/^Password$/, '{{password}}'), click(/^Login$/), finishAction]),
        adapter: saucedemo,
        authorizedTargets: [origin],
        sandboxOrigins: [origin],
        artifactsDir: path.join(tempDir(), 'shots'),
      });
      const by = (text: string) => report.findings.find((f) => f.title.includes(text))!;
      const add = by('Add to cart does nothing');
      expect([add.classification, add.verificationStatus, add.requirementId]).toEqual(['confirmed-defect', 'reproduced', 'REQ-CART-01']);
      expect(add.actualResult).toContain('Gamma Pack');
      expect(add.reproductionSteps.join(' | ')).toMatch(/password of test account.*Click "Add to cart" for the item "Gamma Pack" \| Verify/);
      expect(add.evidence![0]!.before).toBeTruthy();
      expect(by('Remove does nothing').actualResult).toContain('Alpha Mug');
      expect(by('same picture').classification).toBe('suspected-defect');
      expect(report.summary.confirmedDefects).toBe(2);
    } finally {
      await shop.close();
    }
  });

  it('reports nothing when every control works', async () => {
    const { report } = await run(false);
    expect(report.findings.filter((f) => f.classification.endsWith('defect'))).toEqual([]);
  });
});

describe('self-contained defect reports', () => {
  it('names the account, gives verified readable steps and before/after screenshots, in every export', async () => {
    const { report, dir } = await run(true);
    expect(report.account).toEqual({ alias: 'test account (no alias given)', role: 'not specified' });
    const f = report.findings.find((x) => x.checkType === 'total_equals_sum')!;
    expect(f.account).toEqual(report.account);
    expect(f.preconditions[0]).toContain('Test account: "test account (no alias given)"');
    expect(f.preconditions.join(' ')).toContain('new private browser window');
    expect(f.stepsVerified).toBe(true);
    const written = f.reproductionSteps.join('\n');
    expect(written).toMatch(/^Open http/);
    expect(written).toContain('Type the password of test account');
    expect(written).toContain('Click "Add to cart" for the item "Beta Lamp"');
    expect(written).toMatch(/Verify: the totals equal the sum/);
    expect(written).not.toMatch(/\{\{|\be\d+\b|REQ-/);
    expect(f.evidence!.length).toBeGreaterThan(0);
    for (const e of f.evidence!) {
      expect(existsSync(path.join(dir, e.before!))).toBe(true);
      expect(existsSync(path.join(dir, e.after!))).toBe(true);
    }
    for (const out of [toMarkdown(report), toHtml(report), toJson(report)]) {
      expect(out).toContain('test account (no alias given)');
      expect(out).not.toContain(DEMO_CREDENTIALS.password);
    }
    expect(toMarkdown(report)).toContain(`Before: ![Before step ${f.evidence![0]!.step}]`);
  });

  it('can replay a saved run into a new report without a model, leaving the original alone', async () => {
    const shop = await startSpaShop(true);
    try {
      const origin = new URL(shop.url).origin;
      // Audits off: this test is about replaying recorded decisions, and the v2 audits would add
      // their own (unreplayed) accessibility and layout findings about this minimal test shop.
      const config = runConfig(`${shop.url}/`, { requirements: 'REQ-LIST-ORDER: Sorting works.', maxSteps: 20, audits: false });
      const deps = { adapter: saucedemo, authorizedTargets: [origin], sandboxOrigins: [origin] };
      const first = await executeRun('99999999-9999-4999-8999-999999999998', config, {
        ...deps,
        provider: new ScriptedProvider([fill(/^Username$/, '{{username}}'), fill(/^Password$/, '{{password}}'), click(/^Login$/), fill(/^sort$/, 'lohi'), check('list_order', 'price_asc'), finishAction]),
        artifactsDir: path.join(tempDir(), 'shots'),
      });
      const saved = JSON.stringify(first);
      const again = await executeRun('99999999-9999-4999-8999-999999999997', config, { ...deps, provider: new RecordedProvider(first), artifactsDir: path.join(tempDir(), 'shots') });
      expect(again.findings.map((f) => [f.checkType, f.verificationStatus])).toEqual([['list_order', 'reproduced']]);
      expect(again.usage.actualCostUsd).toBe(0);
      expect(JSON.stringify(first)).toBe(saved);
    } finally {
      await shop.close();
    }
  });
});
