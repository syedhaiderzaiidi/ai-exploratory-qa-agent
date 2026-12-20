import type { Criterion, EvidenceRef, TestResult } from '../../shared/hybrid.ts';
import type { Requirement, RunConfig } from '../../shared/schemas.ts';
import { resolveAccount } from '../account.ts';
import { adapterFor, type ApplicationAdapter } from '../adapters/index.ts';
import { saveImage } from '../executor.ts';
import { deriveCriteria, GENERIC_REQUIREMENT, imageCriterion } from '../hybrid/criteria.ts';
import { TargetPolicy } from '../policy.ts';
import { Redactor } from '../redact.ts';
import { parseRequirements } from '../requirements.ts';
import { planChecks, type Check } from './checks.ts';
import { Blocked, Driver, type Observed, type VerifyContext } from './driver.ts';

/**
 * Runs the deterministic checks, each in its own new browser session, and
 * repeats a failing one in another to tell a defect from a fluke. No model.
 */

export interface VerifyOptions {
  executionId: string;
  authorizedTargets: string[];
  sandboxOrigins?: string[];
  artifactsDir: string;
  appVersion?: string;
  adapter?: ApplicationAdapter;
  headless?: boolean;
  executablePath?: string;
  signal?: AbortSignal;
  onEvent?: (message: string) => void;
}

export function verificationContext(config: RunConfig, opts: VerifyOptions): VerifyContext {
  const policy = new TargetPolicy(config, opts.authorizedTargets);
  const adapter = opts.adapter ?? adapterFor(policy.origin);
  return {
    targetUrl: config.targetUrl,
    credentials: config.credentials,
    account: resolveAccount(config, adapter),
    adapter,
    policy,
    redactor: new Redactor([config.credentials?.username, config.credentials?.password]),
    artifactsDir: opts.artifactsDir,
    headless: opts.headless ?? true,
    executablePath: opts.executablePath,
    isSandbox: (opts.sandboxOrigins ?? ['http://127.0.0.1:4310', 'http://localhost:4310']).includes(policy.origin),
    signal: opts.signal ?? new AbortController().signal,
  };
}

/** The checks that apply to these requirements. */
export function checksFor(requirements: Requirement[], criteria: Criterion[] = deriveCriteria(requirements)): Check[] {
  const shop = criteria.some((c) => /^(cart|listing)\./.test(c.feature));
  const all = shop && !criteria.some((c) => c.requirementId === GENERIC_REQUIREMENT) ? [...criteria, imageCriterion()] : criteria;
  return planChecks(all, (id) => requirements.find((r) => r.id === id)?.text ?? '');
}

async function attempt(check: Check, ctx: VerifyContext): Promise<Observed[]> {
  let driver: Driver | undefined;
  const empty = (outcome: 'blocked' | 'inconclusive', reason: string): Observed[] => [
    { path: 'other', outcome, items: [], failedItems: [], expected: check.criterion.text, actual: reason, variant: undefined, steps: driver ? [...driver.steps] : [], shots: [] },
  ];
  try {
    driver = await Driver.open(ctx);
    const observed = await check.run(driver);
    // Guarantee every failing deterministic result carries at least one screenshot for evidence gating.
    let fallback: Buffer | undefined;
    for (const o of observed) {
      if (o.outcome === 'fail' && o.shots.length === 0) {
        fallback ??= await driver.session.capture();
        if (fallback) o.shots.push({ caption: driver.steps.at(-1) ?? `Verify ${check.id}`, after: fallback });
      }
    }
    return observed;
  } catch (err) {
    const message = ctx.redactor.text((err as Error).message.split('\n')[0] ?? 'failed');
    // The application does not offer this path at all: nothing to verify, and nothing to report.
    if (message === 'NOT_OFFERED') return [];
    return err instanceof Blocked ? empty('blocked', message) : empty('inconclusive', `Automation error: ${message}`);
  } finally {
    await driver?.close();
  }
}

const same = (a: Observed, b: Observed) => a.path === b.path && a.variant === b.variant && a.testCase === b.testCase;

/** Run one check; a failure is run a second time from scratch. */
export async function runOne(check: Check, ctx: VerifyContext, opts: VerifyOptions, sequence = 0): Promise<TestResult[]> {
  const observed = await attempt(check, ctx);
  const again = observed.some((o) => o.outcome === 'fail') && !ctx.signal.aborted ? await attempt(check, ctx) : undefined;
  const dimension = check.id.split(':')[1];
  const out: TestResult[] = [];
  for (const [i, o] of observed.entries()) {
    const repeat = again?.find((x) => same(x, o));
    const reproduced = o.outcome !== 'fail' || !again ? null : repeat?.outcome === 'fail';
    const id = `${opts.executionId.slice(0, 8)}-d${sequence}-${i + 1}`;
    const evidence: EvidenceRef[] = [];
    for (const [n, shot] of o.shots.entries()) {
      for (const when of ['before', 'after'] as const) {
        const image = shot[when];
        const file = image && (await saveImage(opts.artifactsDir, `${id}-${n}-${when}`, image));
        if (file) evidence.push({ store: 'hybrid', executionId: opts.executionId, file, caption: `${when === 'before' ? 'Before' : 'After'}: ${shot.caption}` });
      }
    }
    const criterion = check.criterion;
    out.push({
      id,
      source: 'deterministic',
      executionId: opts.executionId,
      requirementId: criterion.requirementId,
      criterionId: criterion.id,
      feature: criterion.feature,
      // A failure that does not repeat is not established either way.
      outcome: reproduced === false ? 'inconclusive' : o.outcome,
      variant: o.variant ?? (criterion.variants.length ? dimension : undefined),
      testCase: o.testCase ?? (criterion.cases.length ? dimension : undefined),
      // A check for one path that could not run still belongs to that path.
      path: o.path === 'other' && criterion.multiPath && dimension ? (dimension as TestResult['path']) : o.path,
      items: o.items,
      failedItems: o.failedItems,
      account: ctx.account,
      origin: ctx.policy.origin,
      appVersion: opts.appVersion ?? 'unknown',
      testData: ctx.redactor.text(o.testData ?? ''),
      preconditions: [ctx.credentials ? `Signed in as "${ctx.account.alias}" (${ctx.account.role})` : 'Signed out', 'New browser session, empty cart'],
      expected: o.expected,
      actual: ctx.redactor.text(o.actual),
      assertion: check.id,
      weaknesses: [],
      failure: o.failure,
      reason: reproduced === false ? `Failed once and then did not: ${ctx.redactor.text(o.actual)}` : o.outcome === 'blocked' || o.outcome === 'inconclusive' ? o.actual : undefined,
      steps: o.steps,
      reproduced,
      evidence,
      console: criterion.feature === 'health.console' && o.outcome === 'fail' ? [o.actual] : [],
      network: [],
      at: new Date().toISOString(),
      checkId: check.id,
    });
  }
  return out;
}

export async function runVerification(requirements: Requirement[], config: RunConfig, opts: VerifyOptions, criteria?: Criterion[]): Promise<{ results: TestResult[]; notRun: string[] }> {
  const ctx = verificationContext(config, opts);
  const checks = checksFor(requirements, criteria);
  const results: TestResult[] = [];
  const notRun: string[] = [];
  for (const [i, check] of checks.entries()) {
    if (ctx.signal.aborted) {
      notRun.push(check.id);
      continue;
    }
    const found = await runOne(check, ctx, opts, i + 1);
    results.push(...found);
    opts.onEvent?.(`Verified ${check.criterion.requirementId} ${check.id}: ${found.map((r) => r.outcome).join(', ') || 'not offered'}`);
  }
  return { results, notRun };
}

/** Used by approved regression tests: one check against one target, with no model and no saved state. */
export async function runCheck(
  checkId: string,
  target: { requirement: string; targetUrl: string; username?: string; password?: string; adapter?: ApplicationAdapter; artifactsDir: string },
): Promise<TestResult[]> {
  const requirements = parseRequirements(target.requirement);
  const origin = new URL(target.targetUrl).origin;
  const config = {
    targetUrl: target.targetUrl,
    credentials: target.username && target.password ? { username: target.username, password: target.password } : undefined,
    scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: true },
  } as unknown as RunConfig;
  const opts: VerifyOptions = { executionId: 'regression', authorizedTargets: [origin], sandboxOrigins: [], artifactsDir: target.artifactsDir, adapter: target.adapter };
  const check = checksFor(requirements).find((c) => c.id === checkId);
  if (!check) throw new Error(`No deterministic check "${checkId}" applies to the requirement.`);
  return runOne(check, verificationContext(config, opts), opts);
}
