import type { Account, AgentAction, ObservedElement, StepRecord } from '../shared/schemas.ts';

/**
 * Turns recorded automation actions into steps a person can follow without the
 * execution history, and picks which actions belong in them.
 */

export const BROWSER_ACTIONS: readonly AgentAction['type'][] = ['navigate', 'click', 'double_click', 'history', 'fill', 'press', 'set_viewport'];

type Check = Extract<AgentAction, { type: 'check' }>;

const NOUNS: Record<string, string> = { button: 'button', link: 'link', checkbox: 'checkbox', radio: 'option', tab: 'tab' };

/** "Add to cart (Blue Mug)" is how the engine tells identical buttons apart. */
const ITEM_CONTROL = /^(Add to cart|Add|Remove|Delete|Buy|View|Edit) \((.+)\)$/;

export function readableStep(step: Pick<StepRecord, 'action' | 'target'>, account: Account, baseUrl: string): string {
  const a = step.action;
  const target = step.target;
  switch (a.type) {
    case 'navigate':
      return `Go to ${new URL(a.url, baseUrl).href} using the address bar`;
    case 'click': {
      const item = ITEM_CONTROL.exec(target?.name ?? '');
      if (item) return `Click "${item[1]}" for the item "${item[2]}"`;
      return `Click ${control(target, NOUNS[target?.role ?? ''] ?? 'control')}`;
    }
    case 'double_click':
      return `Double-click ${control(target, NOUNS[target?.role ?? ''] ?? 'control')} quickly`;
    case 'history':
      return a.direction === 'reload' ? 'Reload the page' : `Press the browser's ${a.direction === 'back' ? 'Back' : 'Forward'} button`;
    case 'fill': {
      if (target?.tag === 'select') return `Choose "${optionLabel(target, a.value)}" from ${control(target, 'list')}`;
      const field = control(target, 'field');
      // Nothing typed into a password field is ever printed.
      if (a.value === '{{password}}') return `Type the password of test account "${account.alias}" into ${field}`;
      if (target?.inputType === 'password') return `Type a deliberately wrong password into ${field}`;
      if (a.value === '{{username}}') return `Type the username of test account "${account.alias}" into ${field}`;
      return a.value === '' ? `Clear ${field}` : `Type "${a.value}" into ${field}`;
    }
    case 'press':
      return `Press the ${a.key} key`;
    case 'set_viewport':
      return `Resize the browser window to ${a.width} × ${a.height} pixels`;
    case 'check':
      return `Verify: ${readableCheck(a)}`;
    case 'note':
    case 'suspect':
      return `Observe the problem described under "Actual result"`;
    case 'skip':
    case 'finish':
      return '';
  }
}

function control(target: ObservedElement | undefined, noun: string): string {
  return target?.name ? `the "${target.name}" ${noun}` : `the unnamed ${noun}`;
}

function optionLabel(target: ObservedElement, value: string): string {
  const match = target.options?.find((o) => o.startsWith(`${value}: `));
  return match ? match.slice(value.length + 2) : value;
}

export function readableCheck(a: Check): string {
  const text = a.params.text ?? '';
  const order: Record<string, string> = { name_asc: 'by name, A to Z', name_desc: 'by name, Z to A', price_asc: 'by price, low to high', price_desc: 'by price, high to low' };
  const map: Record<Check['checkType'], string> = {
    line_subtotals_consistent: 'each line subtotal equals unit price × quantity',
    total_equals_sum: 'the totals equal the sum of the line items (plus tax, where shown)',
    search_results_match: `the search results for "${a.params.query ?? ''}" are the matching products`,
    submission_rejected: 'the form is rejected with a visible error message',
    submission_accepted: 'the form is accepted and no error message appears',
    text_visible: `"${text}" is shown on the page`,
    text_absent: `"${text}" is not shown on the page`,
    list_order: `the products are listed ${order[text] ?? text}`,
    url_contains: `the address contains "${text}"`,
    no_console_errors: 'the browser developer console (F12) shows no errors',
    no_failed_requests: 'the Network tab of the developer tools (F12) shows no failed requests',
    no_horizontal_overflow: 'the page does not scroll sideways',
    order_total_matches_cart: 'the order total matches the cart total',
    action_had_effect: 'the last click changes something on the page',
    quantity_changed_by: `the quantity changed by exactly ${text || 'one step'}`,
    field_retains_value: `the field still shows "${text}"`,
    no_layout_issues: 'nothing is cut off, overlapping, broken or scrolling sideways',
    accessibility_scan: 'an automated accessibility scan (axe-core) reports no violations',
  };
  return map[a.checkType];
}

/** Said after a step that moved to another page. */
export function arrival(urlBefore: string, urlAfter: string, heading?: string): string {
  const path = (u: string) => {
    try {
      const x = new URL(u);
      return x.pathname + x.search;
    } catch {
      return u;
    }
  };
  if (path(urlBefore) === path(urlAfter)) return '';
  return heading ? ` (the "${heading}" page opens, ${path(urlAfter)})` : ` (the page ${path(urlAfter)} opens)`;
}

/** Written steps taken straight from the run record, for findings no replay covered. */
export function recordedSteps(steps: StepRecord[], upto: number, account: Account, targetUrl: string): string[] {
  const lines = steps
    .filter((s) => s.outcome === 'ok' && (s.index === upto || (s.index < upto && BROWSER_ACTIONS.includes(s.action.type))))
    .map((s) => readableStep(s, account, targetUrl) + arrival(s.urlBefore, s.urlAfter));
  return [`Open ${targetUrl}`, ...lines.filter(Boolean)];
}

/**
 * Candidate shorter paths to a failed check, shortest first: signing in, then
 * either the last few actions or the actions of the check's own scenario. A
 * candidate is used only if replaying it gives the same failure. It must also
 * keep the action right before the check: a broken control can leave the page
 * looking the same whether or not it was used, and the reader still has to use it.
 */
/** Checks that accumulate over a whole run, so no particular action leads to them. */
export const RUN_WIDE_CHECKS = ['no_console_errors', 'no_failed_requests'];

export function shortPaths(steps: StepRecord[], check: StepRecord): StepRecord[][] {
  const before = steps.filter((s) => s.index < check.index && s.outcome === 'ok' && BROWSER_ACTIONS.includes(s.action.type));
  const signIn = signInSteps(steps, check.index);
  const viewport = [...before].reverse().find((s) => s.action.type === 'set_viewport');
  const scenario = check.action.scenarioId;
  const runWide = check.action.type === 'check' && RUN_WIDE_CHECKS.includes(check.action.checkType);
  const trigger = runWide ? undefined : before.at(-1);
  const tails = [0, 1, 2, 3, 5, 7, 8, 12].map((n) => (n ? before.slice(-n) : []));
  const options = [...tails, scenario ? before.filter((s) => s.action.scenarioId === scenario) : []];
  const paths = options.map((extra) => {
    const keep = new Set([...signIn, viewport, trigger, ...extra]);
    return before.filter((s) => keep.has(s));
  });
  const unique = new Map(paths.filter((p) => p.length < before.length).map((p) => [p.map((s) => s.index).join(), p]));
  return [...unique.values()].sort((a, b) => a.length - b.length);
}

/** The last successful sign-in: the two credential fills and the action that submitted them. */
export function signInSteps(steps: StepRecord[], before = Infinity): StepRecord[] {
  const done = steps.filter((s) => s.index < before && s.outcome === 'ok' && BROWSER_ACTIONS.includes(s.action.type));
  const lastFill = (placeholder: string) => [...done].reverse().find((s) => s.action.type === 'fill' && s.action.value === placeholder);
  const user = lastFill('{{username}}');
  const pass = lastFill('{{password}}');
  const submit = pass && done.find((s) => s.index > pass.index && (s.action.type === 'click' || s.action.type === 'press'));
  return user && pass && submit ? done.filter((s) => s === user || s === pass || s === submit) : [];
}
