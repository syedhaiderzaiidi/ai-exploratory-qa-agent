import { sweepControls, type SweepProblem } from './sweep.ts';
import { resolveAccount } from './account.ts';
import { BROWSER_ACTIONS, arrival, readableStep, recordedSteps, shortPaths, RUN_WIDE_CHECKS } from './repro.ts';
import path from 'node:path';
import {
  AgentActionSchema,
  type AgentAction,
  type CheckResult,
  type Finding,
  type Observation,
  type ObservedElement,
  type Requirement,
  type RunConfig,
  type RunEvent,
  type RunReport,
  type StepRecord,
} from '../shared/schemas.ts';
import { adapterFor, type ApplicationAdapter } from './adapters/index.ts';
import { BrowserInfrastructureError, BrowserSession, saveImage } from './executor.ts';
import { PolicyError, TargetPolicy, reviewAction } from './policy.ts';
import { Redactor } from './redact.ts';
import { parseRequirements } from './requirements.ts';
import { evaluateCheck, newMemory, remember, visibleState, type ValidationMemory } from './validator.ts';
import {
  BudgetExceededError,
  MalformedResponseError,
  ProviderTimeoutError,
  ProviderUnavailableError,
  type AgentProvider,
  type CallUsage,
  type StepSummary,
  summariseCoverage,
} from './providers/types.ts';
import { appVersion, playwrightVersion } from './versions.ts';
import { RunIntel, auditFindings, interactionOf, suspicionFindings } from './intel.ts';
import { InvariantEngine } from './oracles/invariants.ts';
import { viewportClass } from './strategy/viewports.ts';
import { mergeDuplicates } from './dedupe.ts';

export interface RunDeps {
  provider: AgentProvider;
  authorizedTargets: string[];
  /** Directory where this run's screenshots are written. */
  artifactsDir: string;
  onEvent?: (e: RunEvent) => void;
  onUpdate?: (r: RunReport) => void;
  signal?: AbortSignal;
  headless?: boolean;
  executablePath?: string;
  providerTimeoutMs?: number;
  maxProviderRetries?: number;
  reproduce?: boolean;
  /** Use every item control after exploration (only where an adapter identifies items). Default: as `reproduce`. */
  sweep?: boolean;
  /** Origins treated as a local sandbox where submit-style controls are allowed. */
  sandboxOrigins?: string[];
  /** Overrides the adapter chosen from the target origin (used by tests). */
  adapter?: ApplicationAdapter;
}

const HISTORY_WINDOW = 12;

export async function executeRun(id: string, config: RunConfig, deps: RunDeps): Promise<RunReport> {
  const started = Date.now();
  const redactor = new Redactor([config.credentials?.username, config.credentials?.password]);
  const requirements = parseRequirements(config.requirements, config.gherkin);
  const signal = deps.signal ?? new AbortController().signal;
  const account = resolveAccount(config, deps.adapter ?? adapterFor(originOf(config.targetUrl)));
  const report: RunReport = {
    schemaVersion: 1,
    id,
    label: config.label,
    account,
    status: 'running',
    config: {
      targetUrl: config.targetUrl,
      requirements: config.requirements,
      gherkin: config.gherkin,
      objectives: config.objectives,
      credentialsProvided: !!config.credentials,
      maxSteps: config.maxSteps,
      budgetUsd: config.budgetUsd,
      scope: config.scope,
      provider: config.provider,
      model: config.model,
      seed: config.seed,
      strategy: config.strategy,
      viewports: config.viewports,
    },
    provider: { id: deps.provider.id, label: deps.provider.label, model: deps.provider.model, live: deps.provider.live },
    requirements,
    steps: [],
    checks: [],
    scenarios: [],
    findings: [],
    summary: emptySummary(requirements.length),
    usage: { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, actualCostUsd: 0, mock: !deps.provider.live },
    environment: { browser: 'not started', playwright: playwrightVersion(), node: process.version, app: appVersion() },
    startedAt: new Date(started).toISOString(),
  };
  const emit = (type: RunEvent['type'], message: string, data?: unknown) => {
    deps.onEvent?.({ runId: id, type, at: new Date().toISOString(), message: redactor.text(message), data });
    deps.onUpdate?.(report);
  };
  let phaseName = 'plan';
  const addUsage = (u: CallUsage) => {
    report.usage.calls += deps.provider.live ? 1 : 0;
    report.usage.inputTokens += u.inputTokens;
    report.usage.outputTokens += u.outputTokens;
    report.usage.estimatedCostUsd = round6(report.usage.estimatedCostUsd + u.reservedUsd);
    report.usage.actualCostUsd = round6(report.usage.actualCostUsd + u.actualUsd);
    report.usage.cacheReadTokens = (report.usage.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
    report.usage.cacheWriteTokens = (report.usage.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    const byPhase = (report.usage.byPhase ??= {});
    const ph = (byPhase[phaseName] ??= { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 });
    ph.calls += deps.provider.live && (u.inputTokens || u.outputTokens) ? 1 : 0;
    ph.inputTokens += u.inputTokens;
    ph.outputTokens += u.outputTokens;
    ph.cacheReadTokens += u.cacheReadTokens ?? 0;
    ph.costUsd = round6(ph.costUsd + u.actualUsd);
    if (deps.provider.live) emit('usage', `Provider usage: $${report.usage.actualCostUsd.toFixed(4)}`, report.usage);
  };

  if (requirements.length === 0) return finalize(report, 'failed', 'No requirements could be parsed from the input.', started, 'provider');

  let policy: TargetPolicy;
  try {
    policy = new TargetPolicy(config, deps.authorizedTargets);
  } catch (err) {
    if (err instanceof PolicyError) return finalize(report, 'blocked', err.message, started, 'policy');
    throw err;
  }
  const isSandbox = (deps.sandboxOrigins ?? ['http://127.0.0.1:4310', 'http://localhost:4310']).includes(policy.origin);
  const intel = new RunIntel(config, requirements);

  emit('status', `Run started with ${deps.provider.label}`);
  let session: BrowserSession | undefined;
  const memory = newMemory();
  const notes: Array<{ step: number; action: Extract<AgentAction, { type: 'note' }>; url: string; screenshot?: string }> = [];
  const skips: Array<{ step: number; action: Extract<AgentAction, { type: 'skip' }>; url: string }> = [];
  const refused: Array<{ step: number; reason: string }> = [];
  let stopReason = 'Agent finished';
  let agentSummary: string | undefined;

  try {
    // ---- Phase 1: requirements analysis & risk-based plan -------------------
    emit('phase', `Analyzing ${requirements.length} requirements`);
    const planInput = {
      requirements,
      objectives: config.objectives,
      gherkin: config.gherkin,
      targetOrigin: policy.origin,
      credentialsAvailable: !!config.credentials,
      maxSteps: config.maxSteps,
      checkResponsive: config.scope.checkResponsive,
    };
    const planned = await callProvider(() => deps.provider.plan(planInput, signal), deps, signal, addUsage);
    addUsage(planned.usage);
    report.plan = planned.value;
    intel.onPlan(report.plan, account?.role || 'default');
    phaseName = 'explore';
    emit('phase', `Test plan ready: ${planned.value.items.length} scenarios`, planned.value);

    // ---- Phase 2: browser exploration loop ---------------------------------
    const adapter = deps.adapter ?? adapterFor(policy.origin);
    if (adapter) report.environment.adapter = adapter.id;
    session = await BrowserSession.launch({
      adapter,
      policy,
      redactor,
      credentials: config.credentials,
      artifactsDir: deps.artifactsDir,
      headless: deps.headless ?? true,
      executablePath: deps.executablePath,
    });
    report.environment.browser = session.browserVersion;
    const first = await session.execute({ type: 'navigate', url: config.targetUrl, rationale: 'Open target' });
    if (!first.ok) throw new BrowserInfrastructureError(`Could not open the target: ${first.message}`);

    let lastActionKey = '';
    let repeats = 0;
    for (let i = 0; i < config.maxSteps; i++) {
      if (signal.aborted) {
        stopReason = 'Cancelled by user';
        break;
      }
      // Reserved viewport slices: the switch itself is the step's action, chosen without a model call.
      const slice = intel.sliceFor(i);
      // Switch once, when a reserved slice begins; a viewport the explorer picks later is left alone.
      if (slice && i > 0 && i === slice.fromStep && slice.viewport.name !== viewportClass(session.page.viewportSize()?.width ?? 1280)) {
        const sv: AgentAction = { type: 'set_viewport', width: slice.viewport.width, height: slice.viewport.height, rationale: `Reserved ${slice.viewport.name} coverage (${slice.toStep - slice.fromStep} steps)` };
        phaseName = slice.viewport.name === 'desktop' ? 'explore' : `explore-${slice.viewport.name}`;
        const urlNow = redactor.text(session.currentUrl);
        await session.execute(sv);
        report.steps.push({ index: i, timestamp: new Date().toISOString(), action: sv, outcome: 'ok', urlBefore: urlNow, urlAfter: urlNow, pageSummary: `Switched to ${slice.viewport.name}`, consoleErrors: [], networkFailures: [], durationMs: 0 });
        emit('phase', `Testing at ${slice.viewport.name} width (${slice.viewport.width}px) for ${slice.toStep - slice.fromStep} steps`);
        continue;
      }
      const obs = await session.observe();
      remember(memory, obs);
      const vpName = viewportClass(obs.viewport.width);
      await intel.inspect(session, obs, memory, i, i === 0);
      const beforeState = session.observedState;
      const history: StepSummary[] = report.steps.slice(-HISTORY_WINDOW).map((s) => ({
        index: s.index,
        action: describeAction(s.action, s.target),
        outcome: s.outcome,
        message: s.message,
        urlAfter: s.urlAfter,
      }));
      const decided = await callProvider(
        () =>
          deps.provider.decide(
            {
              ...planInput,
              plan: report.plan!,
              observation: obs,
              history,
              checks: report.checks.slice(-20).map(({ checkType, requirementId, status, actual }) => ({ checkType, requirementId, status, actual })),
              // The detailed list is a sliding window; the summary keeps every earlier check visible.
              coverage: summariseCoverage(report.checks),
              stepIndex: i,
              stepsRemaining: config.maxSteps - i,
              guidance: intel.guidance(vpName, beforeState),
            },
            signal,
          ),
        deps,
        signal,
        addUsage,
      );
      addUsage(decided.usage);
      const parsed = AgentActionSchema.safeParse(decided.value);
      if (!parsed.success) throw new MalformedResponseError('Provider returned an action that failed schema validation.');
      const action = parsed.data;
      const stepStart = Date.now();
      const target = 'ref' in action ? session.elementByRef(action.ref) : undefined;
      const step: StepRecord = {
        index: i,
        timestamp: new Date().toISOString(),
        action: redactor.value(action),
        outcome: 'ok',
        target,
        urlBefore: obs.url,
        urlAfter: obs.url,
        pageSummary: pageSummary(obs),
        consoleErrors: obs.newConsoleErrors,
        networkFailures: obs.newNetworkFailures,
        durationMs: 0,
      };

      // Compare the whole action (minus free-text fields) so different checks on one page are not "repeats".
      const { rationale: _r, scenarioId: _s, ...essence } = action as AgentAction & { scenarioId?: string };
      const key = JSON.stringify([essence, obs.url]);
      repeats = key === lastActionKey ? repeats + 1 : 0;
      lastActionKey = key;

      const verdict = reviewAction(action, target, policy, isSandbox);
      let stopNow: string | undefined;
      if (repeats >= 3) {
        step.outcome = 'rejected';
        step.message = 'Same action repeated 4 times without progress; refused.';
      } else if (intel.isRepeatedCheck(action, beforeState)) {
        step.outcome = 'rejected';
        step.message = 'The same check already ran on this unchanged page; its result cannot differ. Refused.';
      } else if (!verdict.allowed) {
        step.outcome = 'rejected';
        step.message = verdict.reason;
        refused.push({ step: i, reason: verdict.reason ?? 'refused' });
      } else if (action.type === 'check') {
        if (action.checkType === 'accessibility_scan') await intel.scanNow(session, memory, vpName);
        const result = evaluateCheck(action, obs, memory, i);
        intel.recordCheck(result, vpName);
        report.checks.push(result);
        step.message = `${result.status.toUpperCase()}: ${result.actual}`;
        if (result.status === 'fail') step.screenshot = await session.screenshot(`check-${action.requirementId}`);
        emit('check', `${action.requirementId} ${action.checkType}: ${result.status}`, result);
      } else if (action.type === 'note') {
        step.screenshot = await session.screenshot(`note-${action.requirementId ?? 'general'}`);
        notes.push({ step: i, action, url: obs.url, screenshot: step.screenshot });
      } else if (action.type === 'suspect') {
        step.screenshot = await session.screenshot(`suspect-${action.requirementId ?? 'general'}`);
        intel.recordModelSuspicion(action, i, obs.url, vpName, step.screenshot);
        step.message = `Suspected: ${action.title}`;
      } else if (action.type === 'skip') {
        skips.push({ step: i, action, url: obs.url });
        step.message = `Blocked: ${action.reason}`;
      } else if (action.type === 'finish') {
        agentSummary = action.summary;
        stopReason = 'Agent finished';
        step.durationMs = Date.now() - stepStart;
        report.steps.push(step);
        emit('step', `Step ${i + 1}: finish`, step);
        break;
      } else {
        if (['click', 'press', 'double_click', 'history'].includes(action.type)) {
          memory.beforeAction = visibleState(obs);
          memory.beforeState = beforeState;
        }
        intel.recordInteraction(action, report.plan, vpName);
        const out = await session.execute(action);
        if (!out.ok) {
          step.outcome = 'error';
          step.message = out.message;
        } else if (action.type !== 'set_viewport' && action.type !== 'navigate') {
          const after = await intel.afterAction(session, action, target, beforeState, memory, i, vpName);
          if (after.suspicions.length) {
            step.message = `Detected: ${after.suspicions.map((x) => x.title).join('; ').slice(0, 300)}`;
            step.screenshot = after.suspicions[0]!.screenshot;
            emit('finding', `Suspicion: ${after.suspicions[0]!.title}`);
          }
          stopNow = after.stop;
        }
        step.urlAfter = redactor.text(session.currentUrl);
      }
      step.durationMs = Date.now() - stepStart;
      report.steps.push(step);
      emit('step', `Step ${i + 1}: ${describeAction(step.action, target)}${step.message ? ` — ${step.message}` : ''}`, step);
      if (i === config.maxSteps - 1) stopReason = `Step limit reached (${config.maxSteps})`;
      // A refused action changed nothing either: it counts towards the no-progress limit.
      if (!stopNow && step.outcome === 'rejected') stopNow = intel.noProgress();
      if (stopNow) {
        stopReason = stopNow;
        break;
      }
    }
    intel.runLevel(report.steps.length - 1);
    const finalObs = await session.observe().catch(() => undefined);
    if (finalObs) remember(memory, finalObs);
    await session.screenshot('final');
  } catch (err) {
    await session?.close();
    session = undefined;
    if (err instanceof BudgetExceededError) {
      stopReason = `Budget exhausted: ${err.message}`;
      report.failureKind = 'budget';
    } else if (signal.aborted || (err as Error).name === 'AbortError') {
      stopReason = 'Cancelled by user';
    } else if (err instanceof BrowserInfrastructureError) {
      buildResults(report, memory, notes, skips, refused, [], undefined);
      return finalize(report, 'failed', err.message, started, 'infrastructure');
    } else if (err instanceof ProviderUnavailableError) {
      return finalize(report, 'blocked', err.message, started, 'provider');
    } else if (err instanceof MalformedResponseError || err instanceof ProviderTimeoutError) {
      buildResults(report, memory, notes, skips, refused, [], undefined);
      return finalize(report, 'failed', err.message, started, 'provider');
    } else {
      buildResults(report, memory, notes, skips, refused, [], undefined);
      return finalize(report, 'failed', `Unexpected error: ${redactor.text((err as Error).message)}`, started, 'infrastructure');
    }
  } finally {
    await session?.close();
  }

  // ---- Phase 3: reproduce failing checks in a fresh browser session --------
  let reproduced: CheckResult[] = [];
  const written = new Map<number, Trail>();
  const cancelled = stopReason === 'Cancelled by user';
  const shouldReproduce = (deps.reproduce ?? true) && !cancelled && (report.checks.some((c) => c.status === 'fail') || intel.suspicions.some((x) => x.source === 'invariant' && x.step >= 0));
  if (shouldReproduce) {
    emit('phase', 'Reproducing failed checks in a fresh browser session');
    try {
      phaseName = 'reproduce';
      const full = await replay(report, config, policy, redactor, deps, report.steps, intel);
      reproduced = full.results;
      for (const [index, trail] of full.trails) written.set(index, trail);
      await shortenTrails(report, config, policy, redactor, deps, reproduced, written);
    } catch (err) {
      emit('log', `Reproduction could not complete: ${(err as Error).message}`);
    }
  }
  buildResults(report, memory, notes, skips, refused, reproduced, agentSummary, shouldReproduce, intel);
  await attachEvidence(report, written, deps.artifactsDir);
  const adapter = deps.adapter ?? adapterFor(policy.origin);
  if (adapter?.item && !cancelled && (deps.sweep ?? deps.reproduce ?? true)) {
    emit('phase', 'Checking every item control and picture');
    try {
      await addSweepFindings(report, await sweepControls(report, config, report.account!, { adapter, policy, redactor, artifactsDir: deps.artifactsDir, headless: deps.headless ?? true, executablePath: deps.executablePath, isSandbox, signal }), deps.artifactsDir);
    } catch (err) {
      emit('log', `Control sweep could not complete: ${redactor.text((err as Error).message)}`);
    }
  }
  report.summary.stopReason = stopReason;
  for (const f of report.findings) emit('finding', `${f.classification}: ${f.title}`, f);
  return finalize(report, cancelled ? 'cancelled' : 'completed', undefined, started);
}

const SWEEP_TEXT: Record<SweepProblem['kind'], { title: string; expected: string; actual: string }> = {
  'add-no-effect': { title: 'Add to cart does nothing for some products', expected: 'Clicking the add control puts the item in the cart', actual: 'Nothing changes after the click' },
  'remove-no-effect': { title: 'Remove does nothing on the product list', expected: 'Clicking Remove takes the item out of the cart', actual: 'Nothing changes after the click' },
  'shared-image': { title: 'Different products show the same picture', expected: 'Each product shows its own picture', actual: 'All products use one image file' },
};

async function addSweepFindings(report: RunReport, problems: SweepProblem[], artifactsDir: string) {
  for (const p of problems) {
    const text = SWEEP_TEXT[p.kind];
    // A dead control against a stated requirement is a defect once it repeats; a shared picture needs a person to judge.
    const confirmed = p.reproduced && !!p.requirementId;
    const finding: Finding = {
      id: `${report.id.slice(0, 8).toUpperCase()}-${String(report.findings.length + 1).padStart(3, '0')}`,
      title: p.requirementId ? `${p.requirementId}: ${text.title}` : text.title,
      description: `Found by the control sweep, which uses every item control without a model. Affected (${p.items.length}): ${p.items.join(', ')}.${p.requirementId ? '' : ' No requirement covers this, so a person should judge it.'}`,
      classification: confirmed ? 'confirmed-defect' : 'suspected-defect',
      severity: p.kind === 'shared-image' ? 'minor' : 'major',
      priority: p.kind === 'shared-image' ? 'P3' : 'P2',
      confidence: confirmed ? 'high' : 'medium',
      verificationStatus: p.kind === 'shared-image' ? 'not-attempted' : p.reproduced ? 'reproduced' : 'not-reproduced',
      requirementId: p.requirementId,
      applicationUrl: p.url,
      account: report.account,
      stepsVerified: p.reproduced,
      preconditions: preconditionsFor(report),
      reproductionSteps: p.lines,
      evidence: [],
      expectedResult: text.expected,
      actualResult: `${text.actual} (${p.items.join(', ')})`,
      consoleErrors: [],
      networkErrors: [],
      browser: report.environment.browser,
      viewport: { width: 1280, height: 800 },
      timestamp: new Date().toISOString(),
    };
    for (const shot of p.shots) {
      const name = `sweep-${finding.id}-step-${shot.step}`;
      finding.evidence!.push({
        step: shot.step,
        caption: shot.caption,
        before: shot.before && (await saveImage(artifactsDir, `${name}-before`, shot.before)),
        after: shot.after && (await saveImage(artifactsDir, `${name}-after`, shot.after)),
      });
    }
    report.findings.push(finding);
    report.summary[confirmed ? 'confirmedDefects' : 'suspectedDefects'] += 1;
  }
}

/* ------------------------------------------------------------------------ */

async function callProvider<T>(fn: () => Promise<T>, deps: RunDeps, signal: AbortSignal, onWasted?: (u: CallUsage) => void): Promise<T> {
  const retries = deps.maxProviderRetries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    try {
      return await withTimeout(fn(), deps.providerTimeoutMs ?? 60_000, signal);
    } catch (err) {
      lastErr = err;
      if (err instanceof MalformedResponseError && err.usage) onWasted?.(err.usage);
      if (err instanceof MalformedResponseError || err instanceof ProviderTimeoutError) continue;
      throw err;
    }
  }
  throw lastErr;
}

function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new ProviderTimeoutError(`Provider did not respond within ${ms} ms`)), ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        clearTimeout(t);
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** What a replay saw on the way to one failed check. */
interface Trail {
  lines: string[];
  shots: Array<{ step: number; caption: string; before?: Buffer; after?: Buffer }>;
  /** The lines are exactly what was replayed to produce the failure. */
  verified: boolean;
}

/** Interactions before a failed check that get before-and-after screenshots. */
const EVIDENCE_STEPS = 3;

/** Replay browser actions in a fresh context and re-evaluate each check among them. */
async function replay(report: RunReport, config: RunConfig, policy: TargetPolicy, redactor: Redactor, deps: RunDeps, steps: StepRecord[], intel?: RunIntel) {
  // v2: the invariants run again on the replay, so a suspicion counts as reproduced only if it recurs.
  const engine = new InvariantEngine();
  const recurred = new Map<string, string[]>();
  const session = await BrowserSession.launch({
    adapter: deps.adapter ?? adapterFor(policy.origin),
    policy,
    redactor,
    credentials: config.credentials,
    artifactsDir: path.join(deps.artifactsDir, 'reproduction'),
    headless: deps.headless ?? true,
    executablePath: deps.executablePath,
  });
  const memory = newMemory();
  const results: CheckResult[] = [];
  const trails = new Map<number, Trail>();
  const lines = [`Open ${config.targetUrl}`];
  let shots: Trail['shots'] = [];
  let skipped = 0;
  let moved: { line: number; from: string } | undefined;
  try {
    await session.execute({ type: 'navigate', url: config.targetUrl, rationale: 'Open target' });
    for (const step of steps) {
      if (deps.signal?.aborted) break;
      const obs = await session.observe();
      remember(memory, obs);
      memory.currentState = session.observedState;
      if (moved) {
        lines[moved.line] += arrival(moved.from, obs.url, obs.headings[0]);
        moved = undefined;
      }
      const a = step.action;
      if (a.type === 'check' && step.outcome === 'ok') {
        const result = evaluateCheck(a, obs, memory, step.index);
        results.push(result);
        if (result.status === 'fail') {
          trails.set(step.index, { lines: [...lines, readableStep(step, report.account!, config.targetUrl)], shots: [...shots], verified: skipped === 0 });
        }
        continue;
      }
      if (step.outcome !== 'ok' || !BROWSER_ACTIONS.includes(a.type)) continue;
      let action: AgentAction = a;
      let target = step.target;
      if ((a.type === 'click' || a.type === 'fill' || a.type === 'double_click') && step.target) {
        const el = resolveElement(obs, step.target);
        if (!el) {
          skipped += 1;
          continue;
        }
        target = el;
        action = { ...a, ref: el.ref };
        // Redacted values are restored to placeholders so credentials are re-substituted.
        if (action.type === 'fill' && report.steps.length) action = restoreFillValue(action, step, config);
      }
      const before = a.type === 'set_viewport' ? undefined : await session.capture();
      const stateBefore = session.observedState;
      if (['click', 'press', 'double_click', 'history'].includes(a.type)) {
        memory.beforeAction = visibleState(obs);
        memory.beforeState = stateBefore;
      }
      if (a.type === 'fill') memory.lastFill = { field: (target?.name ?? '').replace(/\s*\([^)]*\)\s*$/, ''), value: a.value };
      memory.lastTargetItem = target?.item ?? null;
      memory.lastTargetName = target?.name ?? null;
      const outcome = await session.execute(action);
      if (!outcome.ok) {
        skipped += 1;
        continue;
      }
      const caption = readableStep({ action: step.action, target }, report.account!, config.targetUrl);
      lines.push(caption);
      if (intel && stateBefore && a.type !== 'set_viewport' && a.type !== 'navigate') {
        let after = await session.state();
        let waited = 0;
        if (after?.busy.length) ({ state: after, waitedMs: waited } = await session.waitWhileBusy(8000));
        if (after) for (const s of engine.afterAction(interactionOf(action, target), stateBefore, after, waited)) if (!recurred.has(s.signature)) recurred.set(s.signature, [...lines]);
      }
      moved = { line: lines.length - 1, from: obs.url };
      if (a.type !== 'set_viewport') {
        shots = [...shots, { step: lines.length, caption, before, after: await session.capture() }].slice(-EVIDENCE_STEPS);
      }
    }
  } finally {
    await session.close();
  }
  if (intel) {
    for (const s of intel.suspicions.filter((x) => x.source === 'invariant' && x.step >= 0)) {
      s.reproduced = recurred.has(s.signature);
      if (s.reproduced && skipped === 0) s.trail = recurred.get(s.signature);
    }
  }
  return { results, trails, skipped };
}

/** Prefer a shorter set of steps, but only one that has itself been replayed to the same failure. */
async function shortenTrails(report: RunReport, config: RunConfig, policy: TargetPolicy, redactor: Redactor, deps: RunDeps, reproduced: CheckResult[], written: Map<number, Trail>) {
  const done = new Set<string>();
  for (const c of report.checks.filter((x) => x.status === 'fail')) {
    const key = `${c.requirementId}|${c.checkType}`;
    if (done.has(key) || deps.signal?.aborted) continue;
    done.add(key);
    const step = report.steps.find((s) => s.index === c.stepIndex);
    const again = reproduced.find((r) => r.stepIndex === c.stepIndex);
    if (!step || again?.status !== 'fail') continue;
    for (const candidate of shortPaths(report.steps, step)) {
      if (deps.signal?.aborted) break;
      const short = await replay(report, config, policy, redactor, deps, [...candidate, step]);
      const result = short.results.find((r) => r.stepIndex === c.stepIndex);
      const trail = short.trails.get(c.stepIndex);
      const samePage = RUN_WIDE_CHECKS.includes(c.checkType) || result?.url === c.url;
      if (trail && short.skipped === 0 && result?.status === 'fail' && result.actual === c.actual && samePage) {
        written.set(c.stepIndex, trail);
        break;
      }
    }
  }
}

async function attachEvidence(report: RunReport, written: Map<number, Trail>, artifactsDir: string) {
  const byId = new Map<string, Trail>();
  for (const c of report.checks.filter((x) => x.status === 'fail')) {
    const finding = report.findings.find((f) => f.requirementId === c.requirementId && f.checkType === c.checkType && f.classification.endsWith('defect'));
    const trail = written.get(c.stepIndex);
    if (finding && trail && !byId.has(finding.id)) byId.set(finding.id, trail);
  }
  for (const finding of report.findings) {
    const trail = byId.get(finding.id);
    if (!trail) continue;
    finding.reproductionSteps = trail.lines;
    finding.stepsVerified = trail.verified && finding.verificationStatus === 'reproduced';
    finding.evidence = [];
    for (const shot of trail.shots) {
      const name = `repro-${finding.id}-step-${shot.step}`;
      finding.evidence.push({
        step: shot.step,
        caption: shot.caption,
        before: shot.before && (await saveImage(artifactsDir, `${name}-before`, shot.before)),
        after: shot.after && (await saveImage(artifactsDir, `${name}-after`, shot.after)),
      });
    }
  }
}

function restoreFillValue(action: Extract<AgentAction, { type: 'fill' }>, step: StepRecord, config: RunConfig): Extract<AgentAction, { type: 'fill' }> {
  if (!action.value.includes('[REDACTED]') || !config.credentials) return action;
  const isPassword = step.target?.inputType === 'password';
  return { ...action, value: isPassword ? '{{password}}' : '{{username}}' };
}

/** A counter in a label ("Cart, 2 items") differs when fewer steps came before. */
function sameButForCount(obs: Observation, d: ObservedElement): ObservedElement | undefined {
  const shape = (name: string) => name.replace(/\d+/g, '#');
  const matches = /\d/.test(d.name) ? obs.elements.filter((e) => e.role === d.role && shape(e.name) === shape(d.name)) : [];
  return matches.length === 1 ? matches[0] : undefined;
}

function resolveElement(obs: Observation, d: ObservedElement): ObservedElement | undefined {
  return (
    obs.elements.find((e) => e.tag === d.tag && e.role === d.role && e.name === d.name) ??
    obs.elements.find((e) => e.role === d.role && e.name === d.name) ??
    sameButForCount(obs, d)
  );
}

/* ------------------------------------------------------------------------ */

function buildResults(
  report: RunReport,
  memory: ValidationMemory,
  notes: Array<{ step: number; action: Extract<AgentAction, { type: 'note' }>; url: string; screenshot?: string }>,
  skips: Array<{ step: number; action: Extract<AgentAction, { type: 'skip' }>; url: string }>,
  refused: Array<{ step: number; reason: string }>,
  reproduced: CheckResult[],
  agentSummary: string | undefined,
  reproductionAttempted = false,
  intel?: RunIntel,
) {
  const findings: Finding[] = [];
  const now = new Date().toISOString();
  const browser = report.environment.browser;
  let n = 0;
  const nextId = () => `${report.id.slice(0, 8).toUpperCase()}-${String(++n).padStart(3, '0')}`;
  const reqById = new Map(report.requirements.map((r) => [r.id, r]));

  // Failed checks -> defects (deduplicated by requirement + check type).
  const seen = new Set<string>();
  for (const c of report.checks.filter((x) => x.status === 'fail')) {
    const key = `${c.requirementId}|${c.checkType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const step = report.steps.find((s) => s.index === c.stepIndex);
    const replayResult = reproduced.find((r) => r.stepIndex === c.stepIndex);
    const isRepro = replayResult?.status === 'fail';
    const req = reqById.get(c.requirementId);
    const sev = severityFor(req, c.checkType);
    // Repeating a weak assertion proves it repeats, not that it is right: only a check that
    // rests on positive evidence can be confirmed by reproduction.
    const strength = c.strength ?? 'moderate';
    const strongEnough = strength === 'strong' || strength === 'moderate';
    findings.push({
      id: nextId(),
      title: `${c.requirementId}: ${titleFor(c, req)}`,
      description: `Deterministic check "${c.checkType}" failed against requirement ${c.requirementId}${req ? ` — "${req.text}"` : ''}.${strongEnough ? '' : ' The check is a weak assertion (it reads text, not behaviour), so a repeat does not confirm it.'}`,
      classification: isRepro && strongEnough ? 'confirmed-defect' : 'suspected-defect',
      severity: sev.severity,
      priority: sev.priority,
      confidence: isRepro ? (strongEnough ? 'high' : 'medium') : 'medium',
      discoverySource: 'ai-check',
      validationMethod: `Deterministic oracle "${c.checkType}"${isRepro ? '; reproduced in a fresh browser session' : ''}`,
      basis: 'explicit',
      evidenceQuality: strength === 'none' ? 'weak' : strength,
      viewportName: c.viewportName,
      verificationStatus: !reproductionAttempted ? 'not-attempted' : isRepro ? 'reproduced' : 'not-reproduced',
      requirementId: c.requirementId,
      checkType: c.checkType,
      applicationUrl: c.url,
      account: report.account,
      stepsVerified: false,
      preconditions: preconditionsFor(report),
      reproductionSteps: recordedSteps(report.steps, c.stepIndex, report.account!, report.config.targetUrl),
      expectedResult: c.expected,
      actualResult: c.actual,
      screenshot: step?.screenshot,
      consoleErrors: [...new Set(memory.consoleErrors)].slice(0, 5),
      networkErrors: [...new Set(memory.networkFailures)].slice(0, 5),
      browser,
      viewport: viewportAt(report, c.stepIndex),
      timestamp: step?.timestamp ?? now,
    });
  }

  // A model tends to repeat itself while it is stuck, so notes become one finding per
  // requirement. Every distinct text is kept.
  // A live model once sent an empty summary; fall back to its rationale so the finding is never blank.
  const noteText = (nt: (typeof notes)[number]) => nt.action.summary.trim() || nt.action.rationale.trim() || 'No description given.';
  const noteGroups = new Map<string, typeof notes>();
  for (const nt of notes) {
    const key = nt.action.requirementId ?? noteText(nt);
    noteGroups.set(key, [...(noteGroups.get(key) ?? []), nt]);
  }
  for (const group of noteGroups.values()) {
    // Evidence comes from the first sighting, the title from the first explicit summary.
    const nt = group[0]!;
    const headline = noteText(group.find((g) => g.action.summary.trim()) ?? nt);
    const texts = [...new Set(group.map(noteText))];
    const text = texts.join(' | ');
    findings.push({
      id: nextId(),
      title: `Suspected: ${headline.slice(0, 100)}`,
      description: `${text}${texts.length > 1 ? ` (${texts.length} notes merged.)` : ''} This was flagged by the ${report.provider.label} without a deterministic oracle and is not a confirmed defect.`,
      classification: 'suspected-defect',
      severity: 'minor',
      priority: 'P3',
      confidence: 'low',
      verificationStatus: 'not-attempted',
      requirementId: nt.action.requirementId,
      applicationUrl: nt.url,
      account: report.account,
      stepsVerified: false,
      preconditions: preconditionsFor(report),
      reproductionSteps: recordedSteps(report.steps, nt.step, report.account!, report.config.targetUrl),
      expectedResult: nt.action.requirementId ? (reqById.get(nt.action.requirementId)?.text ?? 'See requirement') : 'See requirement',
      actualResult: text,
      screenshot: nt.screenshot,
      consoleErrors: [],
      networkErrors: [],
      browser,
      viewport: viewportAt(report, nt.step),
      timestamp: now,
    });
  }

  for (const s of skips) {
    findings.push({
      id: nextId(),
      title: `Blocked: ${s.action.requirementId}`,
      description: s.action.reason,
      classification: 'blocked-test',
      severity: 'trivial',
      priority: 'P4',
      confidence: 'high',
      verificationStatus: 'not-attempted',
      requirementId: s.action.requirementId,
      applicationUrl: s.url,
      account: report.account,
      preconditions: preconditionsFor(report),
      reproductionSteps: [],
      expectedResult: reqById.get(s.action.requirementId)?.text ?? '',
      actualResult: s.action.reason,
      consoleErrors: [],
      networkErrors: [],
      browser,
      viewport: viewportAt(report, s.step),
      timestamp: now,
    });
  }

  const unclear = new Set<string>();
  for (const c of report.checks.filter((x) => x.status === 'inconclusive')) {
    const key = `${c.requirementId}|${c.checkType}`;
    if (unclear.has(key) || seen.has(key)) continue;
    unclear.add(key);
    findings.push({
      id: nextId(),
      title: `Inconclusive: ${c.requirementId} ${c.checkType}`,
      description: `The evidence supported neither verdict, so nothing is claimed: ${c.actual}`,
      classification: 'inconclusive',
      severity: 'trivial',
      priority: 'P4',
      confidence: 'low',
      verificationStatus: 'not-attempted',
      requirementId: c.requirementId,
      checkType: c.checkType,
      applicationUrl: c.url,
      account: report.account,
      preconditions: preconditionsFor(report),
      reproductionSteps: recordedSteps(report.steps, c.stepIndex, report.account!, report.config.targetUrl),
      expectedResult: c.expected,
      actualResult: c.actual,
      consoleErrors: [],
      networkErrors: [],
      browser,
      viewport: viewportAt(report, c.stepIndex),
      timestamp: now,
      discoverySource: 'ai-check',
      validationMethod: `Deterministic oracle "${c.checkType}" returned INCONCLUSIVE`,
    });
  }

  for (const c of report.checks.filter((x) => x.status === 'error')) {
    findings.push({
      id: nextId(),
      title: `Blocked check: ${c.requirementId} ${c.checkType}`,
      description: `The oracle could not evaluate: ${c.actual}.`,
      classification: 'blocked-test',
      severity: 'trivial',
      priority: 'P4',
      confidence: 'high',
      verificationStatus: 'not-attempted',
      requirementId: c.requirementId,
      checkType: c.checkType,
      applicationUrl: c.url,
      account: report.account,
      preconditions: preconditionsFor(report),
      reproductionSteps: [],
      expectedResult: c.expected,
      actualResult: c.actual,
      consoleErrors: [],
      networkErrors: [],
      browser,
      viewport: viewportAt(report, c.stepIndex),
      timestamp: now,
    });
  }

  // Observations: refused actions, policy-blocked requests, errors not tied to a failed check.
  const failedTypes = new Set(report.checks.filter((c) => c.status === 'fail').map((c) => c.checkType));
  const obsFinding = (title: string, description: string, actual: string): Finding => ({
    id: nextId(),
    title,
    description,
    classification: 'observation',
    severity: 'trivial',
    priority: 'P4',
    confidence: 'high',
    verificationStatus: 'not-attempted',
    applicationUrl: report.config.targetUrl,
    account: report.account,
    preconditions: preconditionsFor(report),
    reproductionSteps: [],
    expectedResult: 'n/a',
    actualResult: actual,
    consoleErrors: [],
    networkErrors: [],
    browser,
    viewport: { width: 1280, height: 800 },
    timestamp: now,
  });
  if (refused.length) {
    findings.push(obsFinding(`${refused.length} agent action(s) refused by the safety policy`, 'Requested actions that would leave the authorized scope or perform restricted operations were refused before execution.', refused.map((r) => `step ${r.step + 1}: ${r.reason}`).slice(0, 8).join(' | ')));
  }
  if (memory.consoleErrors.length && !failedTypes.has('no_console_errors')) {
    findings.push(obsFinding('Console errors recorded', 'Console errors were seen but no requirement check failed on them. Review relevance before reporting.', [...new Set(memory.consoleErrors)].slice(0, 5).join(' | ')));
  }
  if (memory.networkFailures.length && !failedTypes.has('no_failed_requests')) {
    findings.push(obsFinding('Failed network requests recorded', 'Requests failed but no requirement check failed on them. Review relevance before reporting.', [...new Set(memory.networkFailures)].slice(0, 5).join(' | ')));
  }
  let merged = 0;
  if (intel) {
    const ctx = {
      report,
      nextId,
      preconditions: preconditionsFor(report),
      stepsTo: (k: number) => recordedSteps(report.steps, k, report.account!, report.config.targetUrl),
      viewportAt: (k: number) => viewportAt(report, k),
    };
    findings.push(...suspicionFindings(intel, ctx), ...auditFindings(intel, ctx));
    const deduped = mergeDuplicates(findings);
    merged = findings.length - deduped.length;
    findings.splice(0, findings.length, ...deduped);
    const vps = intel.viewportNames();
    report.v2 = {
      strategy: report.config.strategy ?? 'structured',
      viewports: vps,
      coverage: intel.coverage ? (intel.coverage.rows(vps) as unknown as Array<Record<string, unknown>>) : [],
      coverageTotals: intel.coverage ? (intel.coverage.totals(vps) as Record<string, Record<string, number>>) : {},
      audits: { states: intel.states, axeRuns: intel.axeRuns, errors: [...new Set(intel.auditErrors)].slice(0, 10), notes: intel.notes },
      guards: { unchangedStop: intel.stoppedNoProgress, repeatRefusals: intel.repeatRefusals, unchangedStreakMax: intel.unchangedStreakMax },
      suspicions: intel.suspicions.length,
      mergedDuplicates: merged,
    };
  }
  report.findings = findings;

  // Scenarios and coverage.
  const plan = report.plan?.items ?? [];
  report.scenarios = plan.map((item) => {
    const checks = report.checks.filter((c) => c.scenarioId === item.id);
    const blocked = skips.some((s) => s.action.scenarioId === item.id) || checks.some((c) => c.status === 'error');
    const status = checks.some((c) => c.status === 'fail')
      ? 'failed'
      : blocked
        ? 'blocked'
        : checks.length
          ? 'passed'
          : 'not-run';
    return { planItemId: item.id, title: item.title, requirementIds: item.requirementIds, status, checks: checks.length };
  });
  const covered = new Set(report.checks.filter((c) => c.status !== 'error').map((c) => c.requirementId));
  const total = report.requirements.length;
  const coveredCount = report.requirements.filter((r) => covered.has(r.id)).length;
  report.summary = {
    ...report.summary,
    scenariosAttempted: report.scenarios.filter((s) => s.status !== 'not-run').length,
    passed: report.scenarios.filter((s) => s.status === 'passed').length,
    failed: report.scenarios.filter((s) => s.status === 'failed').length,
    blocked: report.scenarios.filter((s) => s.status === 'blocked').length,
    confirmedDefects: findings.filter((f) => f.classification === 'confirmed-defect').length,
    suspectedDefects: findings.filter((f) => f.classification === 'suspected-defect').length,
    observations: findings.filter((f) => f.classification === 'observation').length,
    requirementsCovered: coveredCount,
    requirementsTotal: total,
    coveragePct: total ? Math.round((coveredCount / total) * 1000) / 10 : 0,
    agentSummary,
    reproductionAttempted,
  };
}

function finalize(report: RunReport, status: RunReport['status'], error: string | undefined, started: number, failureKind?: RunReport['failureKind']): RunReport {
  report.status = status;
  if (error) report.error = error;
  if (failureKind) report.failureKind = failureKind;
  if (!report.summary.stopReason) report.summary.stopReason = error ?? status;
  report.finishedAt = new Date().toISOString();
  report.durationMs = Date.now() - started;
  return report;
}

function emptySummary(total: number): RunReport['summary'] {
  return {
    scenariosAttempted: 0,
    passed: 0,
    failed: 0,
    blocked: 0,
    confirmedDefects: 0,
    suspectedDefects: 0,
    observations: 0,
    requirementsCovered: 0,
    requirementsTotal: total,
    coveragePct: 0,
    stopReason: '',
    reproductionAttempted: false,
  };
}

export function describeAction(a: AgentAction, target?: ObservedElement): string {
  const t = target ? `"${target.name || target.tag}" (${target.role})` : '';
  switch (a.type) {
    case 'navigate':
      return `Open ${shortUrl(a.url)}`;
    case 'click':
      return `Click ${t || a.ref}`;
    case 'double_click':
      return `Double-click ${t || a.ref}`;
    case 'history':
      return a.direction === 'reload' ? 'Reload the page' : `Browser ${a.direction}`;
    case 'fill':
      return `Enter "${a.value}" in ${t || a.ref}`;
    case 'press':
      return `Press ${a.key}`;
    case 'set_viewport':
      return `Resize viewport to ${a.width}×${a.height}`;
    case 'check':
      return `Check ${a.checkType} for ${a.requirementId}${a.params.query ? ` (query "${a.params.query}")` : ''}`;
    case 'note':
      return `Note: ${a.summary}`;
    case 'suspect':
      return `Suspect: ${a.title}`;
    case 'skip':
      return `Skip ${a.requirementId}: ${a.reason}`;
    case 'finish':
      return 'Finish';
  }
}

function shortUrl(u: string) {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
}

function pageSummary(o: Observation): string {
  return `${o.headings[0] ?? o.title} — ${o.elements.length} controls${o.alerts.length ? `, alert: ${o.alerts[0]!.slice(0, 80)}` : ''}`;
}

function preconditionsFor(report: RunReport): string[] {
  const account = report.account!;
  const signedIn = report.config.credentialsProvided;
  return [
    signedIn
      ? `Test account: "${account.alias}", role: ${account.role}. Get its password from your team's test data; reports never contain it.`
      : 'No account needed: stay signed out.',
    `Application: ${report.config.targetUrl}`,
    'Start in a new private browser window: signed out, with an empty cart and no saved site data.',
    `Tested with ${report.environment.browser}, window 1280 × 800 unless a step changes it.`,
  ];
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function viewportAt(report: RunReport, step: number) {
  let vp = { width: 1280, height: 800 };
  for (const s of report.steps) {
    if (s.index > step) break;
    if (s.action.type === 'set_viewport' && s.outcome === 'ok') vp = { width: s.action.width, height: s.action.height };
  }
  return vp;
}

function severityFor(req: Requirement | undefined, checkType: string): { severity: Finding['severity']; priority: Finding['priority'] } {
  if (['line_subtotals_consistent', 'total_equals_sum', 'order_total_matches_cart'].includes(checkType)) return { severity: 'critical', priority: 'P1' };
  switch (req?.category) {
    case 'auth':
      return { severity: 'critical', priority: 'P1' };
    case 'checkout':
    case 'cart':
      return { severity: 'major', priority: 'P2' };
    case 'search':
      return { severity: 'major', priority: 'P3' };
    default:
      return { severity: 'minor', priority: 'P3' };
  }
}

function titleFor(c: CheckResult, req?: Requirement): string {
  const map: Record<string, string> = {
    line_subtotals_consistent: 'Line subtotal does not equal unit price × quantity',
    total_equals_sum: 'Cart total does not equal the sum of line subtotals',
    search_results_match: 'Search results do not match the expected products',
    submission_rejected: 'Invalid input was accepted without an error',
    submission_accepted: 'Valid input was rejected',
    text_visible: 'Expected text is missing',
    url_contains: 'Unexpected page after action',
    text_absent: 'Removed or unexpected text is still shown',
    list_order: 'Items are not in the selected order',
    no_console_errors: 'Browser console errors on core pages',
    no_failed_requests: 'Failed network requests on core pages',
    no_horizontal_overflow: 'Horizontal scrolling on mobile viewport',
    order_total_matches_cart: 'Order total differs from cart total',
    action_had_effect: 'A control does nothing when used',
  };
  return map[c.checkType] ?? req?.text ?? c.checkType;
}

function round6(n: number) {
  return Math.round(n * 1e6) / 1e6;
}
