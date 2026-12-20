import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { LimitsSchema, type Criterion, type HybridReport, type Limits, type Mode, type Phase, type TestResult } from '../../shared/hybrid.ts';
import type { RunConfig, RunReport } from '../../shared/schemas.ts';
import { resolveAccount } from '../account.ts';
import { adapterFor, type ApplicationAdapter } from '../adapters/index.ts';
import type { AgentProvider } from '../providers/types.ts';
import { parseRequirements } from '../requirements.ts';
import { executeRun } from '../runner.ts';
import type { RunStore } from '../store.ts';
import { checksFor, runOne, runVerification, verificationContext, type VerifyOptions } from '../verify/engine.ts';
import { deriveCriteria, imageCriterion } from './criteria.ts';
import { isReplay, resultsFromRun, runAccount, sweepResults } from './evidence.ts';
import { investigateQueue, InvestigationProvider, type ReinvestigationRequest } from './investigate.ts';
import { coverage, reconcile } from './reconcile.ts';
import { buildCandidates, buildDefects, buildLedger, buildMetrics, type GroundTruth } from './registry.ts';
import { sha256File, type HybridStore } from './store.ts';

/**
 * One unattended execution: explore, verify, compare, look again at what
 * disagrees, report. It never pauses for a person, a failed phase does not stop
 * the next, and running out of budget stops only the paid work.
 */

export interface HybridRequest {
  mode: Mode;
  config?: RunConfig;
  limits?: Partial<Limits>;
  label?: string;
  appVersion?: string;
  /** Saved exploration run to compare against instead of exploring. */
  aiRunId?: string;
  /** Saved runs or hybrid executions that supply deterministic results. */
  deterministicIds?: string[];
  /** For `investigate`: the execution whose open discrepancies to look at. */
  parentId?: string;
  only?: string[];
}

export interface HybridDeps {
  runs: RunStore;
  store: HybridStore;
  authorizedTargets: string[];
  sandboxOrigins?: string[];
  /** Provider for independent exploration. */
  explorer?: (runId: string, config: RunConfig) => AgentProvider;
  /** Provider for targeted reinvestigation. Absent: discrepancies are flagged without AI. */
  investigator?: (runId: string, budgetUsd: number, config: RunConfig) => AgentProvider;
  /** Spend recorded for a run, including requests whose outcome is unknown. */
  committedUsd?: (runId: string) => number;
  signal?: AbortSignal;
  headless?: boolean;
  executablePath?: string;
  adapter?: ApplicationAdapter;
  onEvent?: (message: string) => void;
  onUpdate?: (report: HybridReport) => void;
  /** Independent defect list, where one exists (never given to any provider). */
  truth?: GroundTruth[];
}

const EXPLORES: Mode[] = ['explore', 'hybrid'];
const VERIFIES: Mode[] = ['verify', 'hybrid'];
const HARNESS_NOTICE = 'Exploration was done by the rule-based harness, not an AI model. Its results sit in the AI column only to exercise the workflow.';

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export async function executeHybrid(id: string, request: HybridRequest, deps: HybridDeps): Promise<HybridReport> {
  const { mode, config } = request;
  if (mode !== 'reconcile' && !config) throw new Error(`Mode "${mode}" needs a target configuration.`);
  const parent = mode === 'investigate' ? await deps.store.load(request.parentId ?? '') : null;
  if (mode === 'investigate' && !parent) throw new Error('The execution to investigate was not found.');
  if (parent && config && new URL(parent.targetUrl).origin !== new URL(config.targetUrl).origin) throw new Error('The target differs from the execution being investigated.');

  const limits = LimitsSchema.parse(request.limits ?? {});
  const started = Date.now();
  const deadline = started + limits.maxDurationMs;
  const signal = AbortSignal.any([deps.signal ?? new AbortController().signal, AbortSignal.timeout(limits.maxDurationMs)]);
  const budgetUsd = mode === 'reconcile' || mode === 'verify' ? 0 : (config?.budgetUsd ?? 0);
  const say = (message: string) => deps.onEvent?.(message);

  /* ---------- Sources already on disk ---------- */

  const loadRun = async (runId: string) => {
    const run = await deps.runs.load(runId);
    if (!run) throw new Error(`Saved run ${runId} was not found.`);
    return run;
  };
  const aiRun = request.aiRunId ? await loadRun(request.aiRunId) : undefined;
  if (aiRun && isReplay(aiRun)) throw new Error('That run replays recorded decisions; it is not independent AI discovery. Use the original run.');

  const targetUrl = config?.targetUrl ?? parent?.targetUrl ?? aiRun?.config.targetUrl ?? (await firstTarget(request, deps));
  const origin = new URL(targetUrl).origin;
  const adapter = deps.adapter ?? adapterFor(origin);
  const requirements = config
    ? parseRequirements(config.requirements, config.gherkin)
    : (parent?.requirements ?? aiRun?.requirements ?? (await firstRequirements(request, deps)));
  const appVersion = request.appVersion?.trim() || parent?.appVersion || 'unknown';

  const report: HybridReport = {
    schemaVersion: 1,
    id,
    mode,
    status: 'running',
    stopReason: '',
    label: request.label,
    targetUrl,
    account: config ? resolveAccount(config, adapter) : (parent?.account ?? (aiRun ? runAccount(aiRun) : { alias: 'not recorded', role: 'not specified' })),
    appVersion,
    adapterId: adapter?.id,
    createdAt: new Date(started).toISOString(),
    limits,
    budgetUsd,
    requirements,
    criteria: [],
    sources: [],
    results: { ai: [], deterministic: [], assisted: [] },
    aiSuspicions: [],
    comparisons: [],
    investigations: [],
    defects: [],
    coverage: { rows: [], totals: { criteria: 0, attempted: 0, ai: 0, deterministic: 0, independentlyVerified: 0, combined: 0 } },
    candidates: [],
    phases: [],
    metrics: buildMetrics({ defects: [], comparisons: [], investigations: [], independentlyVerified: 0, criteria: 0, phases: [] }),
    notices: [],
  };

  const publish = async () => {
    deps.onUpdate?.(report);
    await deps.store.save(report);
  };
  const phase = (name: Phase['name'], status: Phase['status'], since: number, extra: Partial<Phase> = {}) =>
    report.phases.push({ name, status, durationMs: Date.now() - since, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, ...extra });
  const spent = () => round(report.phases.reduce((s, p) => s + p.costUsd, 0));
  const costOf = (run: RunReport) => Math.max(run.usage.actualCostUsd, deps.committedUsd?.(run.id) ?? 0);

  const runSource = async (run: RunReport, role: 'ai' | 'deterministic' | 'replay', independent: boolean) =>
    report.sources.push({ role, executionId: run.id, label: run.label ?? run.provider.label, live: run.provider.live, independent, sha256: await sha256File(path.join(deps.runs.runDir(run.id), 'report.json')) });

  /** AI results are what the explorer asserted; its run's model-free sweep counts as deterministic. */
  const takeExploration = async (run: RunReport) => {
    const criteria = deriveCriteria(requirements);
    const { results, suspicions } = resultsFromRun(run, criteria, 'ai', appVersion);
    report.results.ai = results;
    report.aiSuspicions = suspicions;
    report.findingLedger = run.findings.map((f) => ({ findingId: f.id, title: f.title, classification: f.classification, actual: f.actualResult, destination: 'missing' }));
    report.results.deterministic.push(...sweepResults(run, criteria, appVersion));
    if (!run.provider.live) report.notices.push(HARNESS_NOTICE);
    await runSource(run, 'ai', true);
    await deps.store.snapshot(id, 'ai', results);
  };

  try {
    await publish();

    if (parent) {
      report.sources.push({ role: 'parent', executionId: parent.id, label: `${parent.mode} execution`, live: false, independent: true }, ...parent.sources);
      report.results = structuredClone(parent.results);
      report.aiSuspicions = parent.aiSuspicions;
      report.findingLedger = structuredClone(parent.findingLedger);
      report.investigations = structuredClone(parent.investigations);
      report.notices.push(...parent.notices);
    }

    /* ---------- 1. Independent exploration ---------- */

    if (aiRun) await takeExploration(aiRun);
    else if (EXPLORES.includes(mode) && config) {
      const since = Date.now();
      say('Exploring independently');
      try {
        const runId = randomUUID();
        // Part of the budget is held back so that disagreements can still be looked at.
        const share = mode === 'hybrid' && deps.investigator ? 1 - limits.investigationReserve : 1;
        const exploreConfig: RunConfig = { ...config, budgetUsd: round(budgetUsd * share) };
        if (!deps.explorer) throw new Error('No exploration provider is available.');
        const run = await executeRun(runId, exploreConfig, {
          provider: deps.explorer(runId, exploreConfig),
          authorizedTargets: deps.authorizedTargets,
          sandboxOrigins: deps.sandboxOrigins,
          artifactsDir: deps.runs.artifactsDir(runId),
          signal,
          headless: deps.headless,
          executablePath: deps.executablePath,
          adapter: deps.adapter,
          // The control sweep belongs to verification here; the explorer's record holds only its own work.
          sweep: false,
          onEvent: (e) => say(e.message),
        });
        await deps.runs.save(run);
        await takeExploration(run);
        const stopped = run.failureKind === 'budget';
        const failed = run.status === 'failed' || run.status === 'blocked';
        phase('exploration', failed ? 'failed' : stopped ? 'stopped' : 'completed', since, {
          calls: run.usage.calls,
          inputTokens: run.usage.inputTokens,
          outputTokens: run.usage.outputTokens,
          costUsd: costOf(run),
          note: run.error ?? run.summary.stopReason,
        });
        if (stopped) report.notices.push('Exploration stopped at its budget; verification continued.');
        if (failed) report.notices.push(`Exploration did not complete (${run.error ?? run.status}); verification continued.`);
      } catch (err) {
        phase('exploration', 'failed', since, { note: (err as Error).message });
        report.notices.push(`Exploration could not run: ${(err as Error).message}. Verification continued.`);
      }
      await publish();
    }

    /* ---------- 2. Independent verification ---------- */

    for (const sourceId of request.deterministicIds ?? []) {
      const saved = await deps.store.load(sourceId);
      if (saved) {
        report.results.deterministic.push(...saved.results.deterministic);
        report.sources.push({ role: 'deterministic', executionId: saved.id, label: `verification of ${saved.createdAt.slice(0, 10)}`, live: false, independent: true });
        continue;
      }
      const run = await loadRun(sourceId);
      const criteria = deriveCriteria(requirements);
      report.results.deterministic.push(...sweepResults(run, criteria, appVersion));
      if (isReplay(run)) {
        await runSource(run, 'replay', false);
        report.notices.push(`Run ${run.id.slice(0, 8)} replays recorded AI decisions: only its model-free sweep findings were used.`);
        await runSource(run, 'deterministic', true);
      } else {
        // A rule-based harness run is independent of any model; a live run contributes only its sweep.
        if (!run.provider.live) {
          report.results.deterministic.push(...resultsFromRun(run, criteria, 'ai', appVersion).results.map((r) => ({ ...r, source: 'deterministic' as const })));
        }
        await runSource(run, 'deterministic', true);
      }
    }

    if (VERIFIES.includes(mode) && config) {
      const since = Date.now();
      say('Verifying with Playwright');
      try {
        // Verification is given the requirements and nothing the explorer did or said.
        const { results, notRun } = await runVerification(requirements, config, verifyOptions(say));
        report.results.deterministic.push(...results);
        if (results.length && !report.sources.some((s) => s.role === 'deterministic' && s.executionId === id)) {
          report.sources.push({ role: 'deterministic', executionId: id, label: 'Playwright verification', live: false, independent: true });
        }
        phase('verification', notRun.length ? 'stopped' : 'completed', since, { note: notRun.length ? `${notRun.length} check(s) were not run.` : `${results.length} result(s)` });
      } catch (err) {
        phase('verification', 'failed', since, { note: (err as Error).message });
        report.notices.push(`Verification could not run: ${(err as Error).message}`);
      }
    }
    if (report.results.deterministic.length && !parent) await deps.store.snapshot(id, 'deterministic', report.results.deterministic);

    /* ---------- 3. Reconciliation ---------- */

    const reconciling = Date.now();
    const criteria: Criterion[] = deriveCriteria(requirements);
    if (report.results.deterministic.some((r) => r.feature === 'listing.images')) criteria.push(imageCriterion());
    report.criteria = criteria;
    const aiRan = report.sources.some((s) => s.role === 'ai');
    report.comparisons = reconcile(criteria, report.results.ai, report.results.deterministic, { maxEvidenceAgeDays: limits.maxEvidenceAgeDays, aiRan });
    phase('reconciliation', 'completed', reconciling, { note: `${report.comparisons.length} comparison(s)` });
    await publish();

    /* ---------- 4. Targeted investigation ---------- */

    const settled = new Set(report.investigations.filter((i) => i.status === 'resolved').map((i) => i.comparisonKey));
    // Asked to investigate, a failure is worth a look even where no AI has explored yet, and so is anything chosen by hand.
    const wanted = (c: (typeof report.comparisons)[number]) =>
      c.needsInvestigation || (mode === 'investigate' && (!!request.only || (c.deterministic.outcome === 'fail' && c.ai.outcome === 'untested')));
    const queue = report.comparisons
      .filter((c) => !settled.has(c.key) && (!request.only || request.only.includes(c.key)) && wanted(c))
      .map((c) => ({ ...c, needsInvestigation: true }));
    if (config && mode !== 'explore' && mode !== 'reconcile' && queue.length) {
      const since = Date.now();
      say(`Investigating ${queue.length} discrepancies`);
      const runs: RunReport[] = [];
      let spentHere = 0;
      const canAsk = !!deps.investigator && mode !== 'verify';
      const outcome = await investigateQueue({
        queue,
        criteria,
        requirements,
        ai: report.results.ai,
        deterministic: report.results.deterministic,
        limits,
        signal,
        deadline,
        onEvent: say,
        // Spend matters only when the provider charges; a mock or harness provider leaves the budget untouched.
        paid: canAsk && budgetUsd > 0,
        remainingUsd: () => round(budgetUsd - spent() - spentHere),
        rerun: rerunner(criteria),
        reinvestigate: canAsk
          ? async (ask) => {
              const run = await reinvestigate(ask);
              runs.push(run);
              spentHere = round(spentHere + costOf(run));
              return { ...run, usage: { ...run.usage, actualCostUsd: costOf(run) } };
            }
          : undefined,
      });
      report.investigations.push(...outcome.investigations);
      report.results.assisted.push(...outcome.assisted);
      report.incremental = outcome.incremental;
      phase('investigation', outcome.stopped || signal.aborted ? 'stopped' : 'completed', since, {
        calls: runs.reduce((s, r) => s + r.usage.calls, 0),
        inputTokens: runs.reduce((s, r) => s + r.usage.inputTokens, 0),
        outputTokens: runs.reduce((s, r) => s + r.usage.outputTokens, 0),
        costUsd: round(spentHere),
        note:
          outcome.stopped ??
          `${outcome.investigations.length} discrepancies; ${outcome.incremental.aiRuns} AI run(s), ${outcome.incremental.newDiscoveries} new discovery(ies), ${outcome.incremental.skippedByGate} settled without AI`,
      });
      if (outcome.stopped) report.notices.push(`${outcome.stopped} Remaining discrepancies are flagged for review.`);
    }

    report.status = deps.signal?.aborted ? 'cancelled' : 'completed';
    report.stopReason = deps.signal?.aborted ? 'Cancelled by user' : Date.now() >= deadline ? 'Time limit reached' : 'Finished';
  } catch (err) {
    report.status = 'failed';
    report.stopReason = (err as Error).message.split('\n')[0]!;
  }

  finish(report, deps.truth);
  report.finishedAt = new Date().toISOString();
  await publish();
  return report;

  /* ---------- helpers bound to this execution ---------- */

  function verifyOptions(onEvent?: (m: string) => void): VerifyOptions {
    return {
      executionId: id,
      authorizedTargets: deps.authorizedTargets,
      sandboxOrigins: deps.sandboxOrigins,
      artifactsDir: deps.store.artifactsDir(id),
      appVersion,
      adapter: deps.adapter,
      headless: deps.headless,
      executablePath: deps.executablePath,
      signal,
      onEvent,
    };
  }

  function rerunner(criteria: Criterion[]) {
    const checks = checksFor(requirements, criteria);
    let n = 900;
    return async (result: TestResult) => {
      const check = checks.find((c) => c.id === result.checkId && c.criterion.id === result.criterionId);
      if (!check) return [];
      const opts = verifyOptions();
      return runOne(check, verificationContext(config!, opts), opts, (n += 1));
    };
  }

  async function reinvestigate(ask: ReinvestigationRequest): Promise<RunReport> {
    const runId = randomUUID();
    const images = [];
    for (const ref of ask.evidence) {
      const data = await deps.store.image(ref, deps.runs);
      if (data) images.push({ caption: ref.caption, data });
    }
    const narrow: RunConfig = {
      ...config!,
      requirements: ask.requirement,
      gherkin: undefined,
      objectives: ask.brief,
      maxSteps: ask.maxActions,
      budgetUsd: ask.budgetUsd,
      label: `Reinvestigation: ${ask.comparison.criterionId} (attempt ${ask.attempt})`,
    };
    const run = await executeRun(runId, narrow, {
      provider: new InvestigationProvider(deps.investigator!(runId, ask.budgetUsd, narrow), ask.comparison.requirementId, images),
      authorizedTargets: deps.authorizedTargets,
      sandboxOrigins: deps.sandboxOrigins,
      artifactsDir: deps.runs.artifactsDir(runId),
      signal,
      headless: deps.headless,
      executablePath: deps.executablePath,
      adapter: deps.adapter,
      sweep: false,
    });
    await deps.runs.save(run);
    if (run.findings.length) {
      const { suspicions } = resultsFromRun(run, report.criteria, 'assisted', appVersion);
      report.aiSuspicions.push(...suspicions);
      report.findingLedger ??= [];
      for (const f of run.findings) {
        if (!report.findingLedger.some((e) => e.findingId === f.id)) {
          report.findingLedger.push({ findingId: f.id, title: f.title, classification: f.classification, actual: f.actualResult, destination: 'missing' });
        }
      }
    }
    return run;
  }
}

const LOST_NOTICE = 'REPORT INCOMPLETE. The exploration recorded findings that are missing below:';

/** Everything derived from the results. Pure, so it can be recomputed for any saved execution. */
export function finish(report: HybridReport, truth?: GroundTruth[]): HybridReport {
  report.coverage = coverage(report.criteria, report.results.ai, report.results.deterministic, report.comparisons);
  report.defects = buildDefects({
    criteria: report.criteria,
    results: report.results,
    suspicions: report.aiSuspicions,
    comparisons: report.comparisons,
    investigations: report.investigations,
  });
  if (report.findingLedger) {
    report.findingLedger = buildLedger(report.findingLedger, report.defects, [...report.results.ai, ...report.results.deterministic, ...report.results.assisted]);
    const lost = report.findingLedger.filter((e) => e.destination === 'missing');
    report.notices = report.notices.filter((n) => !n.startsWith(LOST_NOTICE));
    if (lost.length) report.notices.unshift(`${LOST_NOTICE} ${lost.map((e) => `${e.findingId} "${e.title}"`).join('; ')}`);
  }
  report.candidates = buildCandidates({
    defects: report.defects,
    results: report.results,
    comparisons: report.comparisons,
    requirements: report.requirements,
    targetUrl: report.targetUrl,
    adapterId: report.adapterId,
  });
  report.metrics = buildMetrics({
    defects: report.defects,
    comparisons: report.comparisons,
    investigations: report.investigations,
    independentlyVerified: report.coverage.totals.independentlyVerified,
    criteria: report.coverage.totals.criteria,
    phases: report.phases,
    truth,
  });
  return report;
}

async function firstSource(request: HybridRequest, deps: HybridDeps) {
  const id = request.deterministicIds?.[0];
  if (!id) throw new Error('Reconciliation needs at least one saved run or execution.');
  const hybrid = await deps.store.load(id);
  if (hybrid) return { targetUrl: hybrid.targetUrl, requirements: hybrid.requirements };
  const run = await deps.runs.load(id);
  if (!run) throw new Error(`Saved run ${id} was not found.`);
  return { targetUrl: run.config.targetUrl, requirements: run.requirements };
}

async function firstTarget(request: HybridRequest, deps: HybridDeps) {
  return (await firstSource(request, deps)).targetUrl;
}

async function firstRequirements(request: HybridRequest, deps: HybridDeps) {
  return (await firstSource(request, deps)).requirements;
}
