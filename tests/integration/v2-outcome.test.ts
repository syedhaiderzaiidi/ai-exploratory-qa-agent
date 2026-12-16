import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { executeRun } from '../../src/agent/runner.ts';
import type { AgentAction } from '../../src/shared/schemas.ts';
import type { DecisionContext } from '../../src/agent/providers/types.ts';
import { ScriptedProvider, finishAction, runConfig, tempDir } from '../support/fixtures.ts';
import { LAB_REQUIREMENTS, startLab } from '../support/v2-lab.ts';

/**
 * Outcome validation against a real browser. This file uses only interfaces that
 * existed before version 2, so it can be run unchanged against the frozen code to
 * show that these cases were misjudged there (see VALIDATION-METHODOLOGY.md).
 */

const ref = (ctx: DecisionContext, name: RegExp) => {
  const found = ctx.observation.elements.find((e) => name.test(e.name));
  if (!found) throw new Error(`No element named ${name} on ${ctx.observation.url}`);
  return found.ref;
};
const go = (url: string): AgentAction => ({ type: 'navigate', url, rationale: 'open' });
const fill = (name: RegExp, value: string) => (ctx: DecisionContext): AgentAction => ({ type: 'fill', ref: ref(ctx, name), value, rationale: 'type' });
const click = (name: RegExp) => (ctx: DecisionContext): AgentAction => ({ type: 'click', ref: ref(ctx, name), rationale: 'use' });
const accepted = (requirementId: string): AgentAction => ({ type: 'check', checkType: 'submission_accepted', requirementId, params: {}, rationale: 'verify' });

async function run(faulty: boolean, script: Array<AgentAction | ((ctx: DecisionContext) => AgentAction)>) {
  const lab = await startLab(faulty);
  try {
    const origin = new URL(lab.url).origin;
    return await executeRun(crypto.randomUUID(), runConfig(`${lab.url}/`, { requirements: LAB_REQUIREMENTS, maxSteps: 12, scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: false } }), {
      provider: new ScriptedProvider([...script, finishAction]),
      authorizedTargets: [origin],
      sandboxOrigins: [origin],
      artifactsDir: path.join(tempDir(), 'shots'),
    });
  } finally {
    await lab.close();
  }
}

/** Open a path on the lab, whatever port it was given. */
const open = (p: string) => (ctx: DecisionContext): AgentAction => go(`${new URL(ctx.observation.url).origin}${p}`);
const subscribe = [open('/subscribe'), fill(/Email address/, 'reader@example.test'), click(/^Subscribe$/), () => accepted('REQ-NEWS-01')];
const contact = [open('/contact'), fill(/Message/, 'Hello there'), click(/^Send$/), () => accepted('REQ-CONT-01')];
const verdict = (report: Awaited<ReturnType<typeof run>>) => report.checks.find((c) => c.checkType === 'submission_accepted')!.status;

describe('submission outcomes need positive evidence', () => {
  it('a refusal shown only as a red banner without any ARIA role is not "accepted" (faulty)', async () => {
    const report = await run(true, subscribe);
    expect(verdict(report)).toBe('fail');
    expect(report.findings.some((f) => f.requirementId === 'REQ-NEWS-01' && (f.classification === 'confirmed-defect' || f.classification === 'suspected-defect'))).toBe(true);
  }, 180_000);

  it('a real confirmation is accepted (clean)', async () => {
    const report = await run(false, subscribe);
    expect(verdict(report)).toBe('pass');
    expect(report.findings.filter((f) => f.classification === 'confirmed-defect')).toEqual([]);
  }, 180_000);

  it('a "Sending…" state that never finishes is not success (faulty)', async () => {
    expect(verdict(await run(true, contact))).not.toBe('pass');
  }, 180_000);

  it('a send that completes and says so is accepted (clean)', async () => {
    expect(verdict(await run(false, contact))).toBe('pass');
  }, 180_000);
});
