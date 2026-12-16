import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { executeRun } from '../../src/agent/runner.ts';
import type { DecisionContext } from '../../src/agent/providers/types.ts';
import type { AgentAction, RunConfig, RunReport } from '../../src/shared/schemas.ts';
import { ScriptedProvider, finishAction, runConfig, tempDir } from '../support/fixtures.ts';
import { LAB_REQUIREMENTS, startLab } from '../support/v2-lab.ts';

/**
 * Version-2 behaviour in a real browser against the controlled lab: each faulty
 * page must produce its finding, and the same script on the correct page must not.
 */

type Step = AgentAction | ((ctx: DecisionContext) => AgentAction);
const ref = (ctx: DecisionContext, name: RegExp) => {
  const found = ctx.observation.elements.find((e) => name.test(e.name));
  if (!found) throw new Error(`No element named ${name} on ${ctx.observation.url}`);
  return found.ref;
};
const open = (p: string) => (ctx: DecisionContext): AgentAction => ({ type: 'navigate', url: `${new URL(ctx.observation.url).origin}${p}`, rationale: 'open' });
const fill = (name: RegExp, value: string) => (ctx: DecisionContext): AgentAction => ({ type: 'fill', ref: ref(ctx, name), value, rationale: 'type' });
const click = (name: RegExp) => (ctx: DecisionContext): AgentAction => ({ type: 'click', ref: ref(ctx, name), rationale: 'use' });
const check = (checkType: string, requirementId: string, text?: string): AgentAction => ({ type: 'check', checkType, requirementId, params: { text }, rationale: 'verify' }) as AgentAction;

async function run(faulty: boolean, script: Step[], overrides: Partial<RunConfig> = {}, provider?: ScriptedProvider): Promise<RunReport> {
  const lab = await startLab(faulty);
  try {
    const origin = new URL(lab.url).origin;
    const config = runConfig(`${lab.url}/`, { requirements: LAB_REQUIREMENTS, maxSteps: 14, viewports: ['desktop'], scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: false }, ...overrides });
    return await executeRun(crypto.randomUUID(), config, { provider: provider ?? new ScriptedProvider([...script, finishAction]), authorizedTargets: [origin], sandboxOrigins: [origin], artifactsDir: path.join(tempDir(), 'shots') });
  } finally {
    await lab.close();
  }
}

const defects = (r: RunReport) => r.findings.filter((f) => f.classification === 'confirmed-defect' || f.classification === 'suspected-defect');
const signatures = (r: RunReport) => r.findings.map((f) => f.signature ?? '').join('\n');

describe('state transitions and calculations (basket)', () => {
  const script: Step[] = [open('/basket'), click(/Increase quantity of Blue cup/), check('quantity_changed_by', 'REQ-CART-01', '+1')];

  it('faulty: "+" lowers the quantity, the counter goes stale and the total leaves out delivery', async () => {
    const r = await run(true, script);
    expect(r.checks.find((c) => c.checkType === 'quantity_changed_by')).toMatchObject({ status: 'fail', strength: 'strong' });
    const sig = signatures(r);
    expect(sig).toMatch(/^quantity-step\|/m);
    expect(sig).toMatch(/^counter-lines\|/m);
    expect(r.findings.some((f) => f.signature?.startsWith('money|') && f.discoverySource === 'invariant')).toBe(true);
    // The wrong-direction step is an invariant with strong evidence that recurred in a fresh session.
    expect(r.findings.find((f) => f.signature?.startsWith('quantity-step'))).toMatchObject({ classification: 'confirmed-defect', verificationStatus: 'reproduced' });
  }, 240_000);

  it('clean: the same steps produce no defect', async () => {
    const r = await run(false, script);
    expect(r.checks.find((c) => c.checkType === 'quantity_changed_by')?.status).toBe('pass');
    expect(defects(r)).toEqual([]);
  }, 240_000);
});

describe('data retention (profile)', () => {
  const script: Step[] = [open('/profile'), fill(/Display name/, 'Alexandra Montgomery'), fill(/Delivery notes/, 'Leave with the neighbour'), click(/^Preview$/), check('field_retains_value', 'REQ-PROF-01', 'Leave with the neighbour')];

  it('faulty: silent truncation and notes wiped by an unrelated control are reported', async () => {
    const r = await run(true, script);
    const sig = signatures(r);
    expect(sig).toMatch(/^truncated\|/m);
    expect(sig).toMatch(/^value-lost\|/m);
    expect(r.checks.find((c) => c.checkType === 'field_retains_value')?.status).toBe('fail');
  }, 240_000);

  it('clean: nothing is lost and nothing is reported', async () => {
    const r = await run(false, script);
    expect(r.checks.find((c) => c.checkType === 'field_retains_value')?.status).toBe('pass');
    expect(defects(r)).toEqual([]);
  }, 240_000);
});

describe('visual, accessibility and mobile audits (layout)', () => {
  const script: Step[] = [open('/layout'), { type: 'set_viewport', width: 375, height: 812, rationale: 'phone' }, check('no_layout_issues', 'REQ-UI-01')];

  it('faulty: sideways scrolling on a phone, missing alt text, low contrast and cramped targets', async () => {
    const r = await run(true, script, { viewports: ['desktop', 'mobile'] });
    expect(r.checks.find((c) => c.checkType === 'no_layout_issues')?.status).toBe('fail');
    const text = r.findings.map((f) => `${f.signature} ${f.title}`).join('\n');
    expect(text).toMatch(/horizontal-overflow/);
    expect(text).toMatch(/image-alt|alt/i);
    expect(text).toMatch(/color-contrast|contrast/i);
    expect(text).toMatch(/target-size/);
    expect(r.findings.filter((f) => f.classification === 'accessibility-violation').length).toBeGreaterThan(0);
    // Accessibility results are never presented as a conformance claim.
    expect(r.findings.filter((f) => f.discoverySource === 'audit').every((f) => !/conforms|compliant/i.test(f.description))).toBe(true);
  }, 240_000);

  it('clean: no layout violation at phone width and no serious accessibility violation', async () => {
    const r = await run(false, script, { viewports: ['desktop', 'mobile'] });
    expect(r.checks.find((c) => c.checkType === 'no_layout_issues')?.status).toBe('pass');
    expect(defects(r)).toEqual([]);
    expect(r.findings.filter((f) => f.classification === 'accessibility-violation' && (f.severity === 'critical' || f.severity === 'major'))).toEqual([]);
  }, 240_000);
});

describe('progress guards', () => {
  it('stops an unproductive loop on an unchanged page without spending further steps', async () => {
    const dead = Array.from({ length: 12 }, () => click(/Load more/));
    const r = await run(true, [open('/stuck'), ...dead], { maxSteps: 14, maxUnchangedStates: 4 });
    expect(r.summary.stopReason).toMatch(/No visible change/);
    expect(r.steps.length).toBeLessThan(10);
    expect(r.v2?.guards.unchangedStop).toBe(true);
  }, 240_000);

  it('refuses the same check on an unchanged page', async () => {
    const same = check('text_visible', 'REQ-UI-01', 'Results');
    const r = await run(false, [open('/stuck'), same, same]);
    expect(r.steps.filter((s) => s.outcome === 'rejected' && /same check/.test(s.message ?? ''))).toHaveLength(1);
    expect(r.checks).toHaveLength(1);
  }, 240_000);
});

describe('coverage and reporting', () => {
  it('records coverage per viewport and never marks phone coverage from desktop work', async () => {
    const r = await run(false, [open('/basket'), click(/Increase quantity of Blue cup/), check('quantity_changed_by', 'REQ-CART-01', '+1')], { viewports: ['desktop', 'mobile'], maxSteps: 4 });
    expect(r.v2?.viewports).toEqual(['desktop']);
    const mobileRows = (r.v2?.coverage ?? []).filter((row) => (row as { viewport?: string }).viewport === 'mobile');
    expect(mobileRows.every((row) => !/validated/.test(String((row as { status?: string }).status)))).toBe(true);
  }, 240_000);
});
