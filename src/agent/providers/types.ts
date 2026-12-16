import type { AgentAction, CheckResult, Observation, ProviderId, Requirement, TestPlan } from '../../shared/schemas.ts';

export interface StepSummary {
  index: number;
  action: string;
  outcome: 'ok' | 'rejected' | 'error';
  message?: string;
  urlAfter: string;
}

export interface PlanInput {
  requirements: Requirement[];
  objectives?: string;
  gherkin?: string;
  targetOrigin: string;
  credentialsAvailable: boolean;
  maxSteps: number;
  checkResponsive: boolean;
}

export interface ImageAttachment {
  caption: string;
  /** Base64 PNG of an already masked screenshot. */
  data: string;
}

export interface DecisionContext extends PlanInput {
  /** Earlier screenshots, sent only when a discrepancy is being reinvestigated. */
  images?: ImageAttachment[];
  plan: TestPlan;
  observation: Observation;
  history: StepSummary[];
  /** The most recent checks, with detail. */
  checks: Pick<CheckResult, 'checkType' | 'requirementId' | 'status' | 'actual'>[];
  /** Every check so far, summarised per requirement (never truncated). */
  coverage?: RequirementCoverage[];
  stepIndex: number;
  stepsRemaining: number;
  /** v2: coverage gaps, charters and known problems (structured strategy). */
  guidance?: import('../intel.ts').Guidance;
}

export interface RequirementCoverage {
  requirementId: string;
  /** Check types run against this requirement, with pass / fail / error counts. */
  checks: Array<{ checkType: string; pass: number; fail: number; error: number }>;
}

export function summariseCoverage(checks: Pick<CheckResult, 'checkType' | 'requirementId' | 'status'>[]): RequirementCoverage[] {
  const byReq = new Map<string, Map<string, { pass: number; fail: number; error: number }>>();
  for (const c of checks) {
    const req = c.requirementId ?? '(none)';
    const types = byReq.get(req) ?? new Map();
    const t = types.get(c.checkType) ?? { pass: 0, fail: 0, error: 0 };
    if (c.status === 'pass') t.pass++;
    else if (c.status === 'fail') t.fail++;
    else t.error++;
    types.set(c.checkType, t);
    byReq.set(req, types);
  }
  return [...byReq].map(([requirementId, types]) => ({ requirementId, checks: [...types].map(([checkType, n]) => ({ checkType, ...n })) }));
}

export interface CallUsage {
  inputTokens: number;
  outputTokens: number;
  /** Upper-bound cost reserved before the call. */
  reservedUsd: number;
  /** Cost computed from the provider's reported usage. 0 for the deterministic provider. */
  actualUsd: number;
  /** Input tokens served from the prompt cache (billed at the cache-read rate). */
  cacheReadTokens?: number;
  /** Input tokens written to the prompt cache. */
  cacheWriteTokens?: number;
}

export interface ProviderResult<T> {
  value: T;
  usage: CallUsage;
}

export interface AgentProvider {
  readonly id: ProviderId;
  readonly label: string;
  readonly model?: string;
  /** true only for a real paid model provider. */
  readonly live: boolean;
  plan(input: PlanInput, signal: AbortSignal): Promise<ProviderResult<TestPlan>>;
  decide(ctx: DecisionContext, signal: AbortSignal): Promise<ProviderResult<AgentAction>>;
}

/** Errors a provider raises; the runner maps them to run outcomes. */
export class ProviderUnavailableError extends Error {
  override name = 'ProviderUnavailableError';
}
export class BudgetExceededError extends Error {
  override name = 'BudgetExceededError';
}
export class MalformedResponseError extends Error {
  override name = 'MalformedResponseError';
  /** Usage already incurred by the malformed call, if any. */
  usage?: CallUsage;
}
export class ProviderTimeoutError extends Error {
  override name = 'ProviderTimeoutError';
}

export const ZERO_USAGE: CallUsage = { inputTokens: 0, outputTokens: 0, reservedUsd: 0, actualUsd: 0 };
