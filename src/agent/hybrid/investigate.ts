import { randomUUID } from 'node:crypto';
import type { Category, Comparison, Criterion, EvidenceRef, IncrementalValue, Investigation, Limits, Resolution, TestResult } from '../../shared/hybrid.ts';
import type { RunReport, TestPlan } from '../../shared/schemas.ts';
import type { AgentProvider, DecisionContext, ImageAttachment, ProviderResult, PlanInput } from '../providers/types.ts';
import { ZERO_USAGE } from '../providers/types.ts';
import { GENERIC_REQUIREMENT } from './criteria.ts';
import { resultsFromRun } from './evidence.ts';
import { cellKey, sideOutcome } from './reconcile.ts';

/**
 * The discrepancy queue. Each disagreement gets one bounded second look; what
 * cannot be settled is flagged for later review and the queue moves on. Nothing
 * here ever waits for a person, and nothing adds to the queue it is working on.
 */

/** Below this, another paid request is not worth starting. */
const MIN_PAID_USD = 0.02;

export interface InvestigateInput {
  queue: Comparison[];
  criteria: Criterion[];
  requirements: Array<{ id: string; text: string }>;
  ai: TestResult[];
  deterministic: TestResult[];
  limits: Limits;
  /** Runs one deterministic check again. Free. */
  rerun?: (result: TestResult) => Promise<TestResult[]>;
  /** One bounded AI reinvestigation run; absent when AI is not available or not approved. */
  reinvestigate?: (request: ReinvestigationRequest) => Promise<RunReport>;
  /** Whether reinvestigation spends money. */
  paid: boolean;
  /** What is left of the execution budget for paid work. */
  remainingUsd: () => number;
  signal: AbortSignal;
  now?: () => number;
  deadline: number;
  onEvent?: (message: string) => void;
}

export interface ReinvestigationRequest {
  comparison: Comparison;
  requirement: string;
  brief: string;
  maxActions: number;
  budgetUsd: number;
  evidence: EvidenceRef[];
  attempt: number;
}

/**
 * Expected-value gate: is a paid AI reinvestigation likely to add information?
 * - A deterministic failure that repeated on a fresh run is already established;
 *   asking the AI to reproduce it again only re-confirms it.
 * - A criterion the AI simply did not reach (coverage gap) with a passing
 *   deterministic check is not a discrepancy.
 * - Everything with a real disagreement, or with no conclusive deterministic
 *   answer, may use the AI.
 */
export function gateFor(comparison: Comparison, rerun: TestResult['outcome'] | 'untested' | undefined): { decision: 'skip' | 'ask-ai'; reason: string; resolution?: Resolution } {
  const det = comparison.deterministic.outcome;
  const ai = comparison.ai.outcome;
  if (det === 'fail' && rerun === 'fail') {
    return { decision: 'skip', resolution: 'confirmed', reason: 'The deterministic failure repeated on an identical fresh run; an AI reproduction would only re-confirm it.' };
  }
  if (ai === 'untested' && det === 'pass') {
    return { decision: 'skip', reason: 'The AI did not reach this criterion and the deterministic check passes: a coverage gap, not a disagreement.' };
  }
  if (ai === 'untested' && det === 'fail' && rerun === undefined) {
    return { decision: 'ask-ai', reason: 'A deterministic failure that could not be re-run: an independent reproduction adds evidence.' };
  }
  return { decision: 'ask-ai', reason: `Disagreement (AI ${ai}, deterministic ${det}${rerun ? `, re-run ${rerun}` : ''}) that existing evidence does not resolve.` };
}

const ORDER: Partial<Record<Category, number>> = { 'potential-false-negative': 0, 'potential-false-positive': 1, 'missed-by-ai': 2, unresolved: 3 };

export async function investigateQueue(input: InvestigateInput): Promise<{ investigations: Investigation[]; assisted: TestResult[]; stopped?: string; incremental: IncrementalValue }> {
  const now = input.now ?? Date.now;
  const seen = new Set<string>();
  const queue = input.queue
    .filter((c) => c.needsInvestigation && !seen.has(c.key) && seen.add(c.key))
    .sort((a, b) => Number(b.contradiction) - Number(a.contradiction) || (ORDER[a.category] ?? 9) - (ORDER[b.category] ?? 9));
  const investigations: Investigation[] = [];
  const assisted: TestResult[] = [];
  let paidStop: string | undefined;
  let started = 0;

  for (const comparison of queue) {
    const inv: Investigation = {
      id: `I-${randomUUID().slice(0, 8)}`,
      comparisonKey: comparison.key,
      category: comparison.category,
      resolution: 'unresolved',
      status: 'skipped',
      reason: '',
      aiAttempts: 0,
      actions: 0,
      costUsd: 0,
      durationMs: 0,
      runIds: [],
    };
    investigations.push(inv);
    const begin = now();
    const halt = input.signal.aborted ? 'Cancelled before this discrepancy was looked at.' : now() >= input.deadline ? 'The time limit was reached.' : started >= input.limits.maxInvestigations ? `The limit of ${input.limits.maxInvestigations} investigations was reached.` : undefined;
    if (halt) {
      inv.reason = halt;
      continue;
    }
    started += 1;
    try {
      await investigateOne(comparison, inv, input, assisted, () => paidStop, (reason) => (paidStop ??= reason));
    } catch (err) {
      // One failed investigation never ends the execution.
      inv.status = 'unresolved';
      inv.reason = `The investigation itself failed: ${(err as Error).message.split('\n')[0]}`;
    }
    inv.durationMs = now() - begin;
    input.onEvent?.(`Investigated ${comparison.criterionId}: ${inv.resolution} (${inv.reason})`);
  }
  // What the paid work added, kept apart from what it cost.
  const known = new Set([...input.ai, ...input.deterministic].filter((r) => r.outcome === 'fail').map((r) => cellKey(input.criteria.find((c) => c.id === r.criterionId), r)));
  const fresh = new Set(assisted.filter((r) => r.outcome === 'fail').map((r) => cellKey(input.criteria.find((c) => c.id === r.criterionId), r)).filter((k) => !known.has(k)));
  const incremental: IncrementalValue = {
    aiRuns: investigations.reduce((s, i) => s + i.aiAttempts, 0),
    spendUsd: Math.round(investigations.reduce((s, i) => s + i.costUsd, 0) * 1e6) / 1e6,
    tokens: investigations.reduce((s, i) => s + (i.tokens ?? 0), 0),
    newDiscoveries: fresh.size,
    reconfirmations: investigations.filter((i) => i.aiAttempts > 0 && i.resolution === 'confirmed' && i.deterministicRerun === 'fail').length,
    skippedByGate: investigations.filter((i) => i.gate?.decision === 'skip').length,
  };
  return { investigations, assisted, stopped: paidStop, incremental };
}

async function investigateOne(
  comparison: Comparison,
  inv: Investigation,
  input: InvestigateInput,
  assisted: TestResult[],
  stoppedBy: () => string | undefined,
  stop: (reason: string) => void,
) {
  const mine = (rs: TestResult[]) => rs.filter((r) => [...comparison.ai.resultIds, ...comparison.deterministic.resultIds].includes(r.id));
  const det = mine(input.deterministic);
  const ai = mine(input.ai);
  const detOutcome = comparison.deterministic.outcome;
  const aiOutcome = comparison.ai.outcome;
  const criterion = input.criteria.find((c) => c.id === comparison.criterionId);
  const settle = (resolution: Resolution, reason: string) => {
    inv.resolution = resolution;
    inv.status = resolution === 'unresolved' ? 'unresolved' : 'resolved';
    inv.reason = reason;
  };

  // A free second run of the deterministic check comes before any paid work.
  const repeatable = det.find((r) => r.checkId);
  if (repeatable && input.rerun) {
    const again = (await input.rerun(repeatable)).filter((r) => cellKey(criterion, r) === comparison.key);
    const outcome = sideOutcome(again);
    if (outcome !== 'untested') inv.deterministicRerun = outcome;
    if ((detOutcome === 'pass' && outcome === 'fail') || (detOutcome === 'fail' && outcome === 'pass')) {
      return settle('intermittent', `The deterministic check said ${detOutcome} and then ${outcome} on an identical run.`);
    }
  }

  if (input.limits.gate) {
    const gate = gateFor(comparison, inv.deterministicRerun ?? (repeatable && input.rerun ? 'untested' : undefined));
    inv.gate = { decision: gate.decision, reason: gate.reason };
    if (gate.decision === 'skip') {
      if (gate.resolution) return settle(gate.resolution, gate.reason);
      inv.status = 'skipped';
      inv.reason = gate.reason;
      return;
    }
  }
  if (comparison.requirementId === GENERIC_REQUIREMENT) return settle('unresolved', 'No requirement or assertion lets the AI judge this; it needs a person.');
  if (!input.reinvestigate || input.limits.maxAttemptsPerDiscrepancy === 0) {
    inv.reason = 'No AI reinvestigation was run (no provider approved for it).';
    return;
  }

  const requirement = input.requirements.find((r) => r.id === comparison.requirementId);
  if (!requirement) return settle('unresolved', 'The requirement text is not available.');
  const brief = briefFor(comparison, criterion, requirement.text, ai, det);
  const evidence = [...det, ...ai].flatMap((r) => r.evidence).slice(-2);

  while (inv.aiAttempts < input.limits.maxAttemptsPerDiscrepancy) {
    const maxActions = input.limits.maxActionsPerDiscrepancy - inv.actions;
    const budget = Math.min(input.limits.maxUsdPerInvestigation - inv.costUsd, input.remainingUsd());
    if (input.signal.aborted) return settle('unresolved', 'Cancelled during the investigation.');
    if (maxActions <= 0) return settle('unresolved', `The limit of ${input.limits.maxActionsPerDiscrepancy} actions was reached.`);
    if ((inv.tokens ?? 0) >= input.limits.maxTokensPerInvestigation) return settle('unresolved', `The limit of ${input.limits.maxTokensPerInvestigation} tokens was reached.`);
    if (input.paid && (stoppedBy() || budget < MIN_PAID_USD)) {
      if (input.remainingUsd() < MIN_PAID_USD) stop('The authorized budget is used up.');
      inv.status = inv.aiAttempts ? 'unresolved' : 'skipped';
      inv.reason = stoppedBy() ?? 'The budget for this investigation is used up.';
      return;
    }
    inv.aiAttempts += 1;
    const run = await input.reinvestigate({ comparison, requirement: `${requirement.id}: ${requirement.text}`, brief, maxActions, budgetUsd: input.paid ? budget : 0, evidence, attempt: inv.aiAttempts });
    inv.runIds.push(run.id);
    inv.actions += run.steps.length;
    inv.costUsd = Math.round((inv.costUsd + run.usage.actualCostUsd) * 1e6) / 1e6;
    inv.tokens = (inv.tokens ?? 0) + run.usage.inputTokens + run.usage.outputTokens;
    inv.aiSummary = run.summary.agentSummary?.slice(0, 500);
    if (run.failureKind === 'budget' && input.remainingUsd() < MIN_PAID_USD) stop('The authorized budget is used up.');

    const found = resultsFromRun(run, input.criteria, 'assisted', det[0]?.appVersion ?? ai[0]?.appVersion).results;
    assisted.push(...found);
    inv.newDiscoveries = (inv.newDiscoveries ?? 0) + found.filter((r) => r.outcome === 'fail' && cellKey(input.criteria.find((c) => c.id === r.criterionId), r) !== comparison.key).length;
    // An attempt that changed nothing on screen for its whole length will not do better a second time.
    if (verdictless(run) && inv.aiAttempts >= 1 && /No visible change/.test(run.summary.stopReason)) return settle('unresolved', 'The reinvestigation made no progress (the page stopped changing); not retried.');
    const verdict = sideOutcome(found.filter((r) => cellKey(criterion, r) === comparison.key));
    if (verdict !== 'pass' && verdict !== 'fail') continue;

    if (detOutcome === 'fail') {
      return verdict === 'fail'
        ? settle('confirmed', 'Reinvestigation reproduced the deterministic failure.')
        : settle('unresolved', 'The AI could not reproduce it. The repeatable deterministic failure stands.');
    }
    if (detOutcome === 'pass') {
      return verdict === 'pass'
        ? settle('false-positive', 'Neither the deterministic check nor the reinvestigation saw the AI’s first failure.')
        : settle('unresolved', 'The AI failed it again while the deterministic check passes: possibly an automation defect or a different path.');
    }
    return verdict === aiOutcome
      ? settle('automation-failure', `The deterministic check could not conclude, but the AI twice reached "${verdict}".`)
      : settle('unresolved', 'The two AI runs disagree and the deterministic check could not conclude.');
  }
  settle('unresolved', `No conclusive assertion after ${inv.aiAttempts} attempt(s).`);
}

const verdictless = (run: RunReport) => !run.checks.some((c) => c.status === 'pass' || c.status === 'fail');

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Only what bears on this one discrepancy. */
export function briefFor(c: Comparison, criterion: Criterion | undefined, requirement: string, ai: TestResult[], det: TestResult[]): string {
  const show = (rs: TestResult[]) =>
    rs.length === 0
      ? 'not tested'
      : rs.map((r) => `${r.outcome}: expected ${clip(r.expected, 160)}; actual ${clip(r.actual, 260)}${r.items.length ? `; items ${clip(r.items.join(', '), 160)}` : ''}`).join(' || ');
  const history = (det[0] ?? ai[0])?.steps ?? [];
  const lead = det[0] ?? ai[0];
  return clip(
    [
      'Targeted reinvestigation of ONE discrepancy. Test nothing else.',
      `Criterion: ${criterion?.text ?? c.criterionId}${c.variant ? ` (variant ${c.variant})` : ''}${c.testCase ? ` (case ${c.testCase})` : ''}${c.path ? ` (path: ${c.path} page)` : ''}.`,
      `Requirement: ${clip(requirement, 300)}`,
      `First AI observation: ${show(ai)}`,
      `Playwright verification: ${show(det)}`,
      `Why it is queued: ${c.category}${c.reasons.length ? ` — ${clip(c.reasons.join(' '), 300)}` : ''}`,
      `Account: ${lead?.account.alias} (${lead?.account.role}). Preconditions: ${lead?.preconditions.join('; ')}.`,
      `Steps seen so far: ${clip(history.slice(-12).join(' > '), 900)}`,
      'Reproduce it yourself, also by another path if there is one. Observe the state before and after each action (action_had_effect right after a click). Consider whether the automation could be wrong. Record the verdict with a check, then finish with one of: confirmed, not reproduced, automation error, inconclusive.',
    ].join('\n'),
    3900,
  );
}

/** Wraps a provider for one investigation: the plan is fixed (free) and screenshots go with the first decision. */
export class InvestigationProvider implements AgentProvider {
  readonly id: AgentProvider['id'];
  readonly label: string;
  readonly live: boolean;
  readonly model: string | undefined;
  private readonly base: AgentProvider;
  private readonly requirementId: string;
  private images: ImageAttachment[];

  constructor(base: AgentProvider, requirementId: string, images: ImageAttachment[] = []) {
    this.base = base;
    this.id = base.id;
    this.label = `${base.label} (targeted reinvestigation)`;
    this.live = base.live;
    this.model = base.model;
    this.requirementId = requirementId;
    this.images = images;
  }

  async plan(_input: PlanInput): Promise<ProviderResult<TestPlan>> {
    return {
      value: { items: [{ id: 'I01', title: 'Reinvestigate one discrepancy', requirementIds: [this.requirementId], technique: 'edge', risk: 'high', rationale: 'Two sources disagree.' }] },
      usage: { ...ZERO_USAGE },
    };
  }

  decide(ctx: DecisionContext, signal: AbortSignal) {
    const images = this.images;
    this.images = [];
    return this.base.decide(images.length ? { ...ctx, images } : ctx, signal);
  }
}
