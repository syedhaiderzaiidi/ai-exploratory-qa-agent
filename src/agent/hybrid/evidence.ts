import type { Criterion, EvidenceRef, FailureKind, Feature, FindingNote, TestResult, Weakness } from '../../shared/hybrid.ts';
import type { Account, CheckResult, CheckType, Finding, RunReport, StepRecord } from '../../shared/schemas.ts';
import { adapterFor } from '../adapters/index.ts';
import { BROWSER_ACTIONS, recordedSteps } from '../repro.ts';
import { controlItem, imageCriterion, pageKind } from './criteria.ts';

/**
 * Turns a saved run into comparable test results. A run is only read; nothing
 * here writes to it. Exploration checks become `ai` results, and the run's
 * control sweep (which no model steers) becomes `deterministic` results.
 */

/** Assertions able to establish each behaviour. Anything else is unrelated to it. */
const EXPECTS: Partial<Record<Feature, CheckType[]>> = {
  'auth.valid-login': ['url_contains', 'text_visible'],
  'auth.rejects-invalid': ['submission_rejected'],
  'auth.logout-protection': ['text_visible', 'text_absent', 'url_contains'],
  'listing.completeness': ['text_visible'],
  'listing.sort': ['list_order'],
  'detail.consistency': ['text_visible'],
  'cart.add': ['action_had_effect', 'text_visible'],
  'cart.remove': ['action_had_effect', 'text_absent'],
  'cart.persistence': ['text_visible'],
  'cart.line-subtotal': ['line_subtotals_consistent'],
  'cart.total': ['total_equals_sum'],
  'cart.quantity-bounds': ['submission_rejected', 'submission_accepted'],
  'checkout.required-fields': ['submission_rejected'],
  'checkout.email-format': ['submission_rejected'],
  'checkout.accepts-valid': ['submission_accepted'],
  'checkout.totals': ['total_equals_sum'],
  'order.confirmation': ['text_visible', 'url_contains'],
  'order.total': ['order_total_matches_cart'],
  'search.match': ['search_results_match'],
  'search.empty': ['text_visible'],
  'health.console': ['no_console_errors', 'no_failed_requests'],
  'layout.responsive': ['no_horizontal_overflow'],
};

const FAILURE: Record<CheckType, FailureKind> = {
  line_subtotals_consistent: 'wrong-value',
  total_equals_sum: 'wrong-value',
  order_total_matches_cart: 'wrong-value',
  list_order: 'wrong-order',
  search_results_match: 'content-mismatch',
  submission_rejected: 'accepted-invalid',
  submission_accepted: 'rejected-valid',
  text_visible: 'content-mismatch',
  text_absent: 'wrong-state',
  url_contains: 'wrong-state',
  action_had_effect: 'no-effect',
  no_console_errors: 'console-error',
  no_failed_requests: 'console-error',
  no_horizontal_overflow: 'layout-overflow',
  quantity_changed_by: 'wrong-value',
  field_retains_value: 'wrong-state',
  no_layout_issues: 'layout-overflow',
  accessibility_scan: 'wrong-state',
};

export function isReplay(report: RunReport): boolean {
  return /replayed/i.test(report.provider.label);
}

/** Reports saved before accounts were recorded name the published account in their label. */
export function runAccount(report: RunReport): Account {
  if (report.account) return report.account;
  const published = adapterFor(new URL(report.config.targetUrl).origin)?.publishedAccounts ?? {};
  const named = /\((\w+)\)/.exec(report.label ?? '')?.[1];
  if (named && published[named]) return { alias: named, role: published[named] };
  return { alias: 'not recorded', role: 'not specified' };
}

const isSweep = (f: Finding) => f.description.startsWith('Found by the control sweep');

interface Change {
  action: 'add' | 'remove';
  item: string;
  url: string;
}

export function resultsFromRun(
  report: RunReport,
  criteria: Criterion[],
  role: 'ai' | 'assisted',
  appVersion = 'unknown',
): { results: TestResult[]; suspicions: FindingNote[] } {
  const account = runAccount(report);
  const origin = new URL(report.config.targetUrl).origin;
  const knownItems = new Set(report.steps.flatMap((s) => controlItem(s.target?.name ?? '')?.item ?? s.target?.item ?? []));
  const results: TestResult[] = [];
  const next = () => `${report.id.slice(0, 8)}-${role}-${results.length + 1}`;
  const base = (criterion: Criterion) => ({
    source: role,
    executionId: report.id,
    requirementId: criterion.requirementId,
    criterionId: criterion.id,
    feature: criterion.feature,
    account,
    origin,
    appVersion,
    preconditions: [report.config.credentialsProvided ? `Signed in as "${account.alias}" (${account.role})` : 'Signed out', 'New browser session, empty cart'],
    console: [] as string[],
    network: [] as string[],
  });

  let change: Change | undefined;
  let viewed: string | undefined;
  let fills: string[] = [];
  for (const step of report.steps) {
    const a = step.action;
    if (step.outcome !== 'ok') continue;
    if (a.type === 'click') {
      const c = controlItem(step.target?.name ?? '');
      if (c?.action === 'view') viewed = c.item;
      else if (c) change = { action: c.action, item: c.item, url: step.urlBefore };
      else if (step.target?.role === 'link' && step.target.item) viewed = step.target.item;
    } else if (a.type === 'fill') {
      fills.push(`${step.target?.name ?? 'field'}="${a.value}"`);
    } else if (a.type === 'check') {
      const check = report.checks.find((c) => c.stepIndex === step.index);
      const picked = check && pickCriterion(criteria, check, change);
      if (check && picked) results.push(fromCheck(report, check, step, picked, { change, viewed, fills: fills.slice(-6), knownItems, id: next(), base: base(picked.criterion) }));
      if (check && check.checkType.startsWith('submission')) fills = [];
    }
  }

  // A skipped requirement is blocked, with its reason, for every criterion not otherwise tried.
  for (const step of report.steps) {
    const a = step.action;
    if (a.type !== 'skip') continue;
    for (const criterion of criteria.filter((c) => c.requirementId === a.requirementId && !results.some((r) => r.criterionId === c.id))) {
      results.push({
        ...base(criterion),
        id: next(),
        outcome: 'blocked',
        path: pageKind(step.urlBefore),
        items: [],
        failedItems: [],
        testData: '',
        expected: criterion.text,
        actual: a.reason,
        reason: a.reason,
        assertion: 'none',
        weaknesses: [],
        steps: [],
        reproduced: null,
        evidence: [],
        at: step.timestamp,
      });
    }
  }

  // Every problem the run recorded is passed on, whatever found it, unless a check result or the sweep already states it.
  const stated = new Set(results.flatMap((r) => r.findingIds ?? []));
  const suspicions = report.findings
    .filter((f) => PROBLEMS.includes(f.classification) && !stated.has(f.id) && !(isSweep(f) && sweepKind(f)))
    .map((f): FindingNote => ({
      executionId: report.id,
      requirementId: f.requirementId,
      text: f.actualResult,
      steps: f.reproductionSteps,
      evidence: evidenceOf(report.id, f),
      finding: {
        id: f.id,
        title: f.title,
        classification: f.classification,
        severity: f.severity,
        priority: f.priority,
        confidence: f.confidence,
        expectedResult: f.expectedResult,
        verificationStatus: f.verificationStatus,
        preconditions: f.preconditions,
        discoverySource: f.discoverySource,
      },
    }));
  return { results, suspicions };
}

/** Classes that report a problem with the application. The rest describe the testing itself. */
const PROBLEMS: Finding['classification'][] = ['confirmed-defect', 'suspected-defect', 'accessibility-violation', 'usability-concern'];

/** The findings a check result restates: the same requirement, assertion and observed value. */
function restated(report: RunReport, check: CheckResult): string[] {
  if (check.status === 'pass') return [];
  return report.findings
    .filter((f) => f.checkType === check.checkType && f.requirementId === check.requirementId && f.actualResult === check.actual)
    .filter((f) => (check.status === 'fail' ? PROBLEMS.includes(f.classification) : f.classification === 'inconclusive'))
    .map((f) => f.id);
}

function fromCheck(
  report: RunReport,
  check: CheckResult,
  step: StepRecord,
  { criterion, unrelated }: { criterion: Criterion; unrelated: boolean },
  ctx: { change?: Change; viewed?: string; fills: string[]; knownItems: Set<string>; id: string; base: Omit<TestResult, 'id' | 'outcome' | 'path' | 'items' | 'failedItems' | 'testData' | 'expected' | 'actual' | 'assertion' | 'weaknesses' | 'steps' | 'reproduced' | 'evidence' | 'at'> },
): TestResult {
  const feature = criterion.feature;
  const action = step.action.type === 'check' ? step.action : undefined;
  const text = action?.params.text;
  const page = pageKind(check.url);
  const usesControl = feature === 'cart.add' || feature === 'cart.remove';
  const path = usesControl && ctx.change ? pageKind(ctx.change.url) : page;
  const named = text && ctx.knownItems.has(text) ? text : undefined;
  const item = usesControl ? (named ?? ctx.change?.item) : feature === 'detail.consistency' ? (named ?? ctx.viewed) : named;
  const items = item ? [item] : [];
  const outcome = check.status === 'error' ? 'inconclusive' : check.status;

  const weaknesses: Weakness[] = [];
  if (unrelated) weaknesses.push('unrelated-assertion');
  // Seeing text on a page other than the one that records the change proves nothing about the change.
  if (check.checkType === 'text_visible' && (feature === 'cart.add' || feature === 'cart.remove') && page !== 'cart') weaknesses.push('visibility-only');
  if (check.checkType === 'url_contains' && feature === 'order.confirmation') weaknesses.push('navigation-only');

  const finding = report.findings.find((f) => f.requirementId === check.requirementId && f.checkType === check.checkType && f.classification.endsWith('defect'));
  const evidence = check.status === 'fail' && finding ? evidenceOf(report.id, finding) : [];
  if (evidence.length === 0 && step.screenshot) evidence.push({ store: 'runs', executionId: report.id, file: step.screenshot, caption: `Check at step ${step.index + 1}` });

  return {
    ...ctx.base,
    id: ctx.id,
    findingIds: restated(report, check),
    outcome,
    variant: feature === 'listing.sort' ? text : undefined,
    testCase: testCase(criterion, check, ctx.fills),
    path,
    items,
    failedItems: outcome === 'fail' ? items : [],
    testData: ctx.fills.join(', '),
    expected: check.expected,
    actual: check.actual,
    assertion: check.checkType,
    weaknesses,
    failure: outcome === 'fail' ? FAILURE[check.checkType] : undefined,
    reason: outcome === 'inconclusive' ? check.actual : undefined,
    steps: finding && check.status === 'fail' ? finding.reproductionSteps : recordedSteps(report.steps.filter((s) => BROWSER_ACTIONS.includes(s.action.type) || s.index === step.index), step.index, ctx.base.account, report.config.targetUrl),
    reproduced: check.status !== 'fail' || !finding || finding.verificationStatus === 'not-attempted' ? null : finding.verificationStatus === 'reproduced',
    evidence,
    console: check.checkType === 'no_console_errors' ? (finding?.consoleErrors ?? []) : [],
    network: check.checkType === 'no_failed_requests' ? (finding?.networkErrors ?? []) : [],
    at: step.timestamp,
  };
}

/** Which criterion of the requirement a check speaks to, judged from the assertion and what preceded it. */
function pickCriterion(criteria: Criterion[], check: CheckResult, change?: Change): { criterion: Criterion; unrelated: boolean } | undefined {
  const own = criteria.filter((c) => c.requirementId === check.requirementId);
  if (own.length === 0) return undefined;
  const has = (f: Feature) => own.find((c) => c.feature === f);
  const onLogin = pageKind(check.url) === 'login';
  const controlled = change && has(change.action === 'add' ? 'cart.add' : 'cart.remove');
  const preferred =
    check.checkType === 'submission_rejected'
      ? (onLogin ? has('auth.rejects-invalid') : /e-?mail/i.test(check.actual) ? has('checkout.email-format') : undefined)
      : ['text_absent', 'text_visible', 'action_had_effect'].includes(check.checkType)
        ? controlled
        : undefined;
  const criterion = preferred ?? own.find((c) => EXPECTS[c.feature]?.includes(check.checkType)) ?? own[0]!;
  const expects = EXPECTS[criterion.feature];
  return { criterion, unrelated: !!expects && !expects.includes(check.checkType) };
}

function testCase(criterion: Criterion, check: CheckResult, fills: string[]): string | undefined {
  if (criterion.cases.length === 0) return undefined;
  const actual = check.actual.toLowerCase();
  if (criterion.feature === 'auth.rejects-invalid') {
    if (/username.*required|required.*username/.test(actual)) return 'missing username';
    if (/password.*required|required.*password/.test(actual)) return 'missing password';
    return 'wrong password';
  }
  if (criterion.feature === 'cart.quantity-bounds') {
    const value = /quantity[^=]*="([^"]*)"/i.exec(fills.join(' '))?.[1];
    if (value === undefined) return undefined;
    if (!/^-?\d+$/.test(value)) return 'not a whole number';
    const n = Number(value);
    if (check.checkType === 'submission_accepted') return n === 1 ? 'minimum' : n === 10 ? 'maximum' : undefined;
    return n < 1 ? 'below minimum' : 'above maximum';
  }
  return criterion.cases.find((c) => actual.includes(c) || (c === 'postal code' && /zip/.test(actual)));
}

function evidenceOf(executionId: string, f: Finding): EvidenceRef[] {
  const out: EvidenceRef[] = [];
  for (const e of f.evidence ?? []) {
    if (e.before) out.push({ store: 'runs', executionId, file: e.before, caption: `Before: ${e.caption}` });
    if (e.after) out.push({ store: 'runs', executionId, file: e.after, caption: `After: ${e.caption}` });
  }
  if (f.screenshot) out.push({ store: 'runs', executionId, file: f.screenshot, caption: f.title });
  return out;
}

const SWEEP_KINDS = [
  { title: /Add to cart does nothing/, feature: 'cart.add', failure: 'no-effect', checkId: 'cart.add:listing' },
  { title: /Remove does nothing/, feature: 'cart.remove', failure: 'no-effect', checkId: 'cart.remove:listing' },
  { title: /show the same picture/, feature: 'listing.images', failure: 'content-mismatch', checkId: 'listing.images' },
] as const;

const sweepKind = (f: Finding) => SWEEP_KINDS.find((k) => k.title.test(f.title));

/**
 * Failures the control sweep of a saved run recorded. The sweep kept no record
 * of what passed, so silence here is "not tested", never a pass.
 */
export function sweepResults(report: RunReport, criteria: Criterion[], appVersion = 'unknown'): TestResult[] {
  const account = runAccount(report);
  const out: TestResult[] = [];
  for (const f of report.findings.filter(isSweep)) {
    const kind = sweepKind(f);
    const criterion = kind && (kind.feature === 'listing.images' ? imageCriterion() : criteria.find((c) => c.feature === kind.feature));
    if (!kind || !criterion) continue;
    const list = f.actualResult.indexOf(' (');
    const items = list < 0 ? [] : f.actualResult.slice(list + 2, -1).split(', ');
    out.push({
      id: `${report.id.slice(0, 8)}-sweep-${out.length + 1}`,
      findingIds: [f.id],
      source: 'deterministic',
      executionId: report.id,
      requirementId: criterion.requirementId,
      criterionId: criterion.id,
      feature: criterion.feature,
      outcome: 'fail',
      path: 'listing',
      items,
      failedItems: items,
      account,
      origin: new URL(report.config.targetUrl).origin,
      appVersion,
      testData: '',
      preconditions: f.preconditions,
      expected: f.expectedResult,
      actual: f.actualResult,
      assertion: kind.feature === 'listing.images' ? 'distinct_item_images' : 'control_sweep',
      weaknesses: [],
      failure: kind.failure,
      steps: f.reproductionSteps,
      reproduced: f.verificationStatus === 'not-attempted' ? null : f.verificationStatus === 'reproduced',
      evidence: evidenceOf(report.id, f),
      console: [],
      network: [],
      at: f.timestamp,
      checkId: kind.checkId,
    });
  }
  return out;
}
