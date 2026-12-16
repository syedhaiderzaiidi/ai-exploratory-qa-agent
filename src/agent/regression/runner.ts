import type { Page } from '@playwright/test';
import type { z } from 'zod';
import type { Observation, ScopeSchema } from '../../shared/schemas.ts';
import { BrowserSession } from '../executor.ts';
import { reviewAction, TargetPolicy } from '../policy.ts';
import { compactObservation } from '../providers/anthropic.ts';
import { BudgetExceededError, MalformedResponseError, type CallUsage } from '../providers/types.ts';
import { appVersion, playwrightVersion } from '../versions.ts';
import { collectView, evaluate, fieldValue, newMemory, rowTexts, type AssertionKind, type AssertionResult, type Memory, type View } from './assertions.ts';
import type { RegressionConfig } from './config.ts';
import { RegressionGuard, type BlockedRequest } from './guard.ts';
import { maskObservation, privacyRedactor } from './privacy.ts';
import type { CaseAction, CaseProvider } from './provider.ts';
import type { RegressionStore } from './store.ts';
import type { TestCase, TestSuite } from './suite.ts';
import { decideVerdict, type Status } from './verdict.ts';

export interface AdditionalDefect {
  caseId: string;
  title: string;
  expected: string;
  actual: string;
  screenshot?: string;
}

export interface CaseResult extends TestCase {
  status: Status;
  /** False when the case never ran (stopped or out of budget before it). */
  executed: boolean;
  why: string;
  actual: string;
  assertions: AssertionResult[];
  actions: string[];
  screenshots: string[];
  blockedRequests: BlockedRequest[];
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
}

export interface RegressionReport {
  id: string;
  suite: { title: string; cases: number };
  agentVersion: string;
  playwright: string;
  browser: string;
  model: string;
  targetUrl: string;
  startUrl: string;
  readOnly: boolean;
  budgetUsd: number;
  status: 'preflight' | 'completed' | 'stopped' | 'aborted';
  stopReason: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  results: CaseResult[];
  additionalDefects: AdditionalDefect[];
  blockedRequests: BlockedRequest[];
  blockedByOrigin: string[];
  reauthentications: number;
}

export interface RegressionDeps {
  executionId: string;
  suite: TestSuite;
  config: RegressionConfig;
  /** Omit for a preflight: sign in, apply the guard, report what it blocks, spend nothing. */
  provider?: CaseProvider;
  authorizedTargets: string[];
  store: RegressionStore;
  /** Ask the person at the keyboard. The page is passed for tests that stand in for them. */
  ask: (message: string, page: Page) => Promise<string>;
  headless?: boolean;
  signal?: AbortSignal;
  log?: (message: string) => void;
  onProgress?: (report: RegressionReport) => void;
}

interface Signals {
  halt?: string;
  authLost?: boolean;
}

const BLOCK_PAGE = /captcha|verify (that )?you('re| are) (a )?human|access denied|you have been blocked|unusual traffic|too many requests/i;
const REPEAT = 'you already did exactly this and the page has not changed';
const MAX_REAUTH = 3;

export async function runRegression(deps: RegressionDeps): Promise<RegressionReport> {
  const { config, suite, store } = deps;
  const signal = deps.signal ?? new AbortController().signal;
  const say = deps.log ?? (() => {});
  const started = Date.now();
  const origin = new URL(config.targetUrl).origin;
  const scope: z.output<typeof ScopeSchema> = { pathPrefixes: [], allowFormSubmission: true, checkResponsive: false };
  // Throws when the operator has not authorized this origin.
  const policy = new TargetPolicy({ targetUrl: config.targetUrl, scope }, deps.authorizedTargets, config.resourceOrigins);
  const guard = new RegressionGuard(config);
  const signals: Signals = {};
  const loginUrl = new RegExp(config.loginUrlPattern, 'i');

  const report: RegressionReport = {
    id: deps.executionId,
    suite: { title: suite.title, cases: suite.cases.length },
    agentVersion: appVersion(),
    playwright: playwrightVersion(),
    browser: '',
    model: deps.provider?.model ?? 'none (preflight)',
    targetUrl: config.targetUrl,
    startUrl: '',
    readOnly: config.readOnly,
    budgetUsd: config.budgetUsd,
    status: 'preflight',
    stopReason: '',
    startedAt: new Date(started).toISOString(),
    finishedAt: '',
    durationMs: 0,
    results: [],
    additionalDefects: [],
    blockedRequests: guard.blocked,
    blockedByOrigin: [],
    reauthentications: 0,
  };

  const session = await BrowserSession.launch({
    policy,
    redactor: privacyRedactor(config.privacy),
    artifactsDir: store.shotsDir,
    headless: deps.headless ?? false,
    attended: true,
    broadControls: true,
    limits: { elements: 150, text: 3000, rows: 60, tables: 12 },
    guard: (request) => guard.review(request),
    onResponse: (status, url, type) => {
      const data = type === 'xhr' || type === 'fetch' || type === 'document';
      const where = url.split('?')[0]!.slice(0, 160);
      if (status === 429) signals.halt ??= `HTTP 429 (rate limited) from ${where}`;
      else if (status === 403 && data) signals.halt ??= `HTTP 403 (unauthorized or blocked) from ${where}`;
      else if (status === 401 && data) signals.authLost = true;
      if (signals.halt) guard.halted = signals.halt;
    },
  });
  report.browser = session.browserVersion;
  const page = session.handle;
  const readView = (): Promise<View> => page.evaluate(collectView, { row: config.rowSelector ?? null, option: config.optionSelector ?? null });
  /** Requests refused only because their host is not listed (the guard's own refusals carry a reason). */
  const foreignRequests = () => [...new Set(session.blockedRequests.filter((r) => !r.endsWith(')')))];

  const signedOut = async () => {
    const url = page.url();
    if (!url.startsWith(origin) || loginUrl.test(url)) return true;
    return (await page.locator('input[type=password]:visible').count().catch(() => 0)) > 0;
  };
  const goTo = async (url: string) => {
    await session.execute({ type: 'navigate', url, rationale: 'Return to the starting page' });
  };
  /** Hand the browser to the operator until they are back on a signed-in page of the application. */
  const attend = async (message: string): Promise<boolean> => {
    session.attended = true;
    for (let i = 0; i < 3; i++) {
      const reply = await deps.ask(`${message}\nPress Enter here when you are done, or type "abort".`, page);
      if (/^abort$/i.test(reply.trim())) return false;
      if (!(await signedOut())) {
        await session.endAttended();
        signals.authLost = false;
        return true;
      }
      say('That page is still a sign-in page or another site.');
    }
    return false;
  };

  const finish = (status: RegressionReport['status'], reason: string) => {
    report.status = status;
    report.stopReason = reason;
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - started;
    report.blockedByOrigin = foreignRequests().slice(0, 50);
    store.log('finished', { status, reason });
    return report;
  };

  let startUrl = '';
  try {
    await page.goto(config.targetUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    if (!(await attend('A browser window is open. Sign in yourself, then go to the page where testing should start (stay in this tab).')))
      return finish('aborted', 'Sign-in was not confirmed.');
    startUrl = page.url();
    report.startUrl = startUrl.split('?')[0]!;
    session.blockedRequests.length = 0;
    guard.blocked.length = 0;
    // Load the starting page once under the guard, so problems show before anything is spent.
    if (config.resetBetweenCases) await goTo(startUrl);
    if (await signedOut()) return finish('aborted', 'Reloading the starting page lost the sign-in. Set "resetBetweenCases": false, or add the token refresh to allowRequests.');
    if (signals.halt) return finish('stopped', signals.halt);
    const view = await readView();
    const summary = [
      `Starting page: ${report.startUrl}`,
      `Visible records read: ${rowTexts(view).length}; columns: ${view.headers.join(' | ') || 'none'}`,
      `Blocked so far: ${guard.blocked.length} request(s) by the guard, ${foreignRequests().length} to unlisted hosts`,
      ...guard.blocked.slice(0, 10).map((b) => `  ${b.method} ${b.url} (${b.reason})`),
      ...foreignRequests().slice(0, 10).map((r) => `  ${r}`),
    ].join('\n');
    say(summary);
    store.log('preflight', summary);
    if (!deps.provider) {
      const image = await session.capture(true);
      if (image) store.screenshot('preflight', image);
      return finish('preflight', 'Preflight only; no model was called.');
    }
    const reply = await deps.ask(`Type START to run ${suite.cases.length} test cases with ${deps.provider.model} (spends up to $${config.budgetUsd.toFixed(2)}). Anything else aborts.`, page);
    if (reply.trim() !== 'START') return finish('aborted', 'The run was not confirmed.');

    // What a results file says if the process dies part way through.
    report.status = 'stopped';
    report.stopReason = 'Run in progress or interrupted';
    const memory = newMemory();
    let stop = '';
    let spent = 0;
    for (const testCase of suite.cases) {
      const result: CaseResult = {
        ...testCase,
        status: 'Blocked',
        executed: false,
        why: '',
        actual: '',
        assertions: [],
        actions: [],
        screenshots: [],
        blockedRequests: [],
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: 0,
      };
      report.results.push(result);
      if (!stop && signal.aborted) stop = 'Cancelled by the operator';
      if (!stop && Date.now() - started > config.maxMinutes * 60_000) stop = `Time limit of ${config.maxMinutes} minutes reached`;
      if (stop) {
        result.why = `Not executed: ${stop}`;
        result.actual = result.why;
        continue;
      }
      say(`${testCase.id} ${testCase.title}`);
      const t0 = Date.now();
      stop = await runCase(result, memory);
      result.durationMs = Date.now() - t0;
      spent += result.costUsd;
      say(`  ${result.status}: ${result.why} ($${spent.toFixed(4)} so far)`);
      store.log('case', { id: result.id, status: result.status, why: result.why });
      deps.onProgress?.(report);
    }
    return finish(stop ? 'stopped' : 'completed', stop || 'All test cases were processed.');
  } finally {
    if (report.results.length && !signal.aborted) await deps.ask('The run has ended; the browser is still signed in. Press Enter to close it.', page).catch(() => '');
    await session.close();
  }

  /** Runs one case. Returns a reason when the whole run must stop. */
  async function runCase(result: CaseResult, memory: Memory): Promise<string> {
    const provider = deps.provider!;
    let stop = '';
    let interrupted: string | undefined;
    let coverage: CaseAction['coverage'] = '';
    let note = '';
    let history: string[] = [];
    const refused: string[] = [];
    const errors: string[] = [];
    const tried = new Set<string>();
    let malformed = 0;
    let blockedFrom = 0;
    guard.caseId = result.id;

    const shot = async (label: string) => {
      const image = await session.capture(true);
      if (!image) return undefined;
      const file = store.screenshot(`${result.id}-${String(result.screenshots.length + 1).padStart(2, '0')}-${label}`, image);
      result.screenshots.push(file);
      return file;
    };
    const reset = async () => {
      blockedFrom = guard.blocked.length;
      if (config.resetBetweenCases || page.url() === 'about:blank') await goTo(startUrl);
      await session.observe(); // drains messages that belong to the reload
    };
    await reset();

    for (let step = 0; step < config.maxStepsPerCase; step++) {
      if (signals.halt) break;
      if (signal.aborted) {
        stop = 'Cancelled by the operator';
        break;
      }
      if (signals.authLost || (await signedOut())) {
        if (report.reauthentications >= MAX_REAUTH) {
          stop = `The session expired more than ${MAX_REAUTH} times`;
          break;
        }
        report.reauthentications++;
        store.log('session-expired', { caseId: result.id });
        if (!(await attend(`The session expired during ${result.id}. Sign in again and return to the starting page.`))) {
          stop = 'The session expired and was not restored';
          break;
        }
        // The case starts again from its first step; nothing half-done is judged.
        history = [];
        refused.length = 0;
        errors.length = 0;
        result.assertions = [];
        tried.clear();
        await reset();
        step = -1;
        continue;
      }
      const raw: Observation = await session.observe();
      errors.push(...raw.newConsoleErrors, ...raw.newNetworkFailures);
      if (BLOCK_PAGE.test(`${raw.title} ${raw.headings.join(' ')}`)) {
        stop = `The site is blocking the browser ("${raw.headings[0] ?? raw.title}")`;
        guard.halted = stop;
        break;
      }
      // A 429 or 403 can arrive while the page is being read.
      if (signals.halt) break;
      const hidden = config.privacy.selectors.length
        ? await page.evaluate((s) => Array.from(document.querySelectorAll(s)).map((e) => (e.textContent ?? '').trim()), config.privacy.selectors.join(','))
        : [];
      const m = maskObservation(raw, config.privacy, hidden);
      // Only what the model needs to act; the local checks read the page themselves.
      const observation = compactObservation({
        url: m.url,
        title: m.title,
        headings: m.headings,
        alerts: m.alerts,
        statusMessages: m.statusMessages,
        textExcerpt: m.textExcerpt,
        elements: m.elements,
        tables: m.tables,
        fields: m.fields,
        dialogs: m.dialogs,
        lastChange: m.lastChange,
      });
      if (result.costUsd >= config.maxCostPerCaseUsd) {
        interrupted = `The per-case spending limit ($${config.maxCostPerCaseUsd}) was reached`;
        break;
      }
      let action: CaseAction;
      try {
        const decided = await provider.next({ suiteRules: suite.preamble, testCase: result, stepsRemaining: config.maxStepsPerCase - step, history, observation }, signal);
        addUsage(result, decided.usage);
        action = decided.value;
      } catch (err) {
        const usage = (err as { usage?: CallUsage }).usage;
        if (usage) addUsage(result, usage);
        if (err instanceof MalformedResponseError && ++malformed < 3) continue;
        if (err instanceof BudgetExceededError) stop = `Budget limit: ${err.message}`;
        else if (err instanceof MalformedResponseError) interrupted = 'The model kept returning invalid actions';
        else stop = `Model provider error: ${(err as Error).message}`;
        break;
      }
      result.executed = true;
      store.log('action', { caseId: result.id, action });
      if (action.type === 'conclude') {
        coverage = action.coverage;
        note = action.actual || action.reason;
        break;
      }
      // The same action on the same page can only give the same answer.
      const key = JSON.stringify([{ ...action, reason: '' }, observation]);
      if (tried.has(key)) {
        history.push(`${action.type} ${action.ref}: refused, ${REPEAT}`);
        if (history.filter((h) => h.endsWith(REPEAT)).length >= 3) {
          interrupted = 'The model repeated itself without progress';
          break;
        }
        continue;
      }
      tried.add(key);
      const outcome = await perform(action, result, memory, errors, shot, refused);
      const shown = privacyRedactor(config.privacy, hidden).text(outcome);
      history.push(shown);
      result.actions.push(outcome);
      store.log('outcome', { caseId: result.id, outcome: shown });
    }

    stop ||= signals.halt ?? '';
    interrupted ??= stop || undefined;
    if (!interrupted && !coverage) interrupted = `No conclusion within ${config.maxStepsPerCase} actions`;
    await shot('final');
    result.blockedRequests = guard.blocked.slice(blockedFrom).filter((b) => !b.ignored);
    const writes = result.blockedRequests.filter((b) => b.method !== 'WEBSOCKET').map((b) => `${b.method} ${b.url} (${b.reason})`);
    const verdict = decideVerdict({ assertions: result.assertions, coverage, interrupted, blockedWrites: writes, refusedControls: refused });
    result.status = verdict.status;
    result.why = verdict.why;
    const checks = result.assertions.map((a) => `[${a.status}] expected ${a.expected}; found ${a.actual}`);
    result.actual = [...checks, note && `Model's note (not evidence): ${note}`].filter(Boolean).join('\n') || verdict.why;
    return stop;
  }

  async function perform(
    action: CaseAction,
    result: CaseResult,
    memory: Memory,
    errors: string[],
    shot: (label: string) => Promise<string | undefined>,
    refused: string[],
  ): Promise<string> {
    const element = action.ref ? session.elementByRef(action.ref) : undefined;
    const what = `${action.type}${element ? ` "${element.name}"` : action.ref ? ` ${action.ref}` : ''}`;
    const done = (o: { ok: boolean; message?: string }) => (o.ok ? 'done' : o.message);
    switch (action.type) {
      case 'click':
      case 'fill': {
        const rationale = action.reason.slice(0, 300);
        const browserAction =
          action.type === 'click' ? ({ type: 'click', ref: action.ref, rationale } as const) : ({ type: 'fill', ref: action.ref, value: action.value, rationale } as const);
        const review = reviewAction(browserAction, element, policy, false);
        if (!review.allowed) return `${what}: refused. ${review.reason}`;
        const veto = action.type === 'click' ? guard.reviewControl(element!) : null;
        if (veto) {
          refused.push(veto);
          return `${what}: refused. ${veto}`;
        }
        const outcome = await session.execute(browserAction);
        return `${what}${action.type === 'fill' ? ` with ${JSON.stringify(action.value)}` : ''}: ${done(outcome)}`;
      }
      case 'press': {
        const outcome = await session.execute({ type: 'press', key: action.key as 'Enter', rationale: '' });
        await page.waitForTimeout(400);
        return `press ${action.key}: ${done(outcome)}`;
      }
      case 'navigate':
        return `navigate ${action.url}: ${done(await session.execute({ type: 'navigate', url: action.url, rationale: '' }))}`;
      case 'back':
        return `back: ${done(await session.execute({ type: 'history', direction: 'back', rationale: '' }))}`;
      case 'scroll_to':
        if (!element) return `${what}: unknown element`;
        await page.locator(`[data-qa-ref="${action.ref}"]`).scrollIntoViewIfNeeded().catch(() => {});
        return `${what}: done`;
      case 'snapshot': {
        const view = await readView();
        const items = action.value === 'options' ? view.options.map((o) => o.toLowerCase()) : rowTexts(view);
        memory.snapshots.set(action.label, items);
        return `snapshot "${action.label}": ${items.length} ${action.value === 'options' ? 'options' : 'rows'}`;
      }
      case 'capture': {
        const value = fieldValue(await readView(), action.field);
        if (value === undefined) return `capture "${action.field}": no such field on this page`;
        memory.captures.set(action.label, value);
        return `capture "${action.field}" as "${action.label}": stored locally`;
      }
      case 'assert': {
        if (!action.assertion) return 'assert: no check was named';
        const request = { ...action, assertion: action.assertion as AssertionKind, valueType: action.value_type };
        let outcome = evaluate(request, await readView(), memory, errors);
        if (outcome.status === 'fail') {
          // A failure is re-read once, so a page that was still loading is not called a defect.
          await page.waitForTimeout(1500);
          const again = evaluate(request, await readView(), memory, errors);
          outcome = again.status === 'fail' ? again : { ...again, status: 'inconclusive', actual: `unstable: first "${outcome.actual}", then "${again.actual}"` };
        }
        result.assertions.push(outcome);
        await shot(`check-${outcome.status}`);
        return `check ${action.assertion}: ${outcome.status.toUpperCase()} (expected ${outcome.expected}; found ${outcome.actual})`;
      }
      case 'note_defect':
        report.additionalDefects.push({ caseId: result.id, title: action.title, expected: action.expected, actual: action.actual, screenshot: await shot('defect') });
        return `note_defect: recorded "${action.title}"`;
      default:
        return `${what}: not supported`;
    }
  }

  function addUsage(result: CaseResult, u: CallUsage) {
    result.calls++;
    result.inputTokens += u.inputTokens;
    result.outputTokens += u.outputTokens;
    result.costUsd += u.actualUsd;
  }
}
