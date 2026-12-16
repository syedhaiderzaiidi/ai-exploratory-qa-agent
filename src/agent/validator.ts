import type { AgentAction, CheckResult, Observation, ObservedElement, ObservedTable } from '../shared/schemas.ts';
import type { LayoutIssue } from './audit/layout.ts';
import type { A11yIssue } from './audit/a11y.ts';
import { assessSubmission } from './oracles/outcome.ts';
import { toneOf, type PageState } from './oracles/state.ts';

/**
 * Deterministic oracles. A provider (AI or deterministic) may only *choose*
 * which check to run and against which requirement; the verdict always comes
 * from this code, computed from observed page state and the run's own memory.
 */

export interface ValidationMemory {
  /** Product names seen on an unfiltered listing (largest set observed). */
  catalogNames: string[] | null;
  lastCartTotalCents: number | null;
  consoleErrors: string[];
  networkFailures: string[];
  /** What was on screen just before the latest click or key press. */
  beforeAction: string | null;
  /** v2: full page state just before the latest click, key press or history move. */
  beforeState?: PageState | null;
  /** v2: page state at the latest observation. */
  currentState?: PageState | null;
  /** v2: the latest typed value and the field it went into. */
  lastFill?: { field: string; value: string } | null;
  /** v2: the item the latest click belonged to, if any. */
  lastTargetItem?: string | null;
  /** Accessible name of the last control used ("Increase quantity of Blue cup"). */
  lastTargetName?: string | null;
  /** v2: deterministic audit results for the current state. */
  layoutIssues?: LayoutIssue[];
  a11yIssues?: A11yIssue[] | null;
}

export function newMemory(): ValidationMemory {
  return { catalogNames: null, lastCartTotalCents: null, consoleErrors: [], networkFailures: [], beforeAction: null, beforeState: null, currentState: null, lastFill: null, lastTargetItem: null, layoutIssues: [], a11yIssues: null };
}

/** What a user can see change: the controls on offer, the text and the address. */
export const visibleState = (o: Observation) => JSON.stringify([o.url, o.elements.map((e) => [e.name, e.value]), o.textExcerpt, o.alerts, o.statusMessages, o.outsideText]);

export function parseMoney(text: string): number | null {
  const m = /(-?)[$€£]?\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\b/.exec(text);
  if (!m) return null;
  const whole = Number(m[2]!.replace(/,/g, ''));
  const cents = whole * 100 + Number(m[3]);
  return m[1] === '-' ? -cents : cents;
}

function lastMoney(cells: string[]): number | null {
  for (let i = cells.length - 1; i >= 0; i--) {
    const v = parseMoney(cells[i]!);
    if (v !== null) return v;
  }
  return null;
}

const amount = (c: number | null, currency: string) => (c === null ? 'unknown' : `${currency}${(c / 100).toFixed(2)}`);

export function findTotal(table: ObservedTable): number | null {
  for (const row of table.footer) if (row.some((c) => /\btotal\b/i.test(c))) return lastMoney(row);
  return null;
}

interface Columns {
  price: number;
  qty: number;
  subtotal: number;
}

function columns(table: ObservedTable): Columns | null {
  const idx = (re: RegExp) => table.headers.findIndex((h) => re.test(h));
  const price = idx(/price/i);
  const qty = idx(/qty|quantity/i);
  const subtotal = idx(/subtotal|line total|amount/i);
  // The subtotal column is optional: without one a line's amount is price × quantity.
  if (price < 0 || qty < 0) return null;
  return { price, qty, subtotal };
}

function lineTable(obs: Observation): ObservedTable | undefined {
  return obs.tables.find((t) => columns(t) !== null);
}

const isSearchBox = (e: ObservedElement) => e.role === 'searchbox' || /search/i.test(e.name);

function searchBoxValue(obs: Observation): string | null {
  const box = obs.elements.find(isSearchBox);
  return box ? (box.value ?? '') : null;
}

const TYPED_INPUTS = new Set(['text', 'email', 'tel', 'url', 'number']);

/**
 * The form field showing this text. Field contents are on screen but not part of
 * the page text. A search box does not count: finding the query in it says
 * nothing about the results.
 */
function fieldShowing(obs: Observation, needle: string): ObservedElement | undefined {
  return obs.elements.find(
    (e) => (e.tag === 'textarea' || (e.tag === 'input' && TYPED_INPUTS.has(e.inputType ?? 'text'))) && !isSearchBox(e) && (e.value ?? '').toLowerCase().includes(needle),
  );
}

/** Update memory from a fresh observation. Called after every observation. */
export function remember(memory: ValidationMemory, obs: Observation): void {
  memory.consoleErrors.push(...obs.newConsoleErrors);
  memory.networkFailures.push(...obs.newNetworkFailures);
  const query = searchBoxValue(obs);
  const urlQuery = safeQuery(obs.url);
  if (obs.listItems.length > 0 && (query === null || query === '') && !urlQuery) {
    if (!memory.catalogNames || obs.listItems.length >= memory.catalogNames.length) memory.catalogNames = [...obs.listItems];
  }
  const t = obs.tables.find((x) => findTotal(x) !== null);
  if (t) memory.lastCartTotalCents = findTotal(t);
}

function safeQuery(url: string): string {
  try {
    return new URL(url).searchParams.get('q') ?? '';
  } catch {
    return '';
  }
}

type CheckAction = Extract<AgentAction, { type: 'check' }>;

export function evaluateCheck(action: CheckAction, obs: Observation, memory: ValidationMemory, stepIndex: number): CheckResult {
  const base = {
    stepIndex,
    checkType: action.checkType,
    requirementId: action.requirementId,
    scenarioId: action.scenarioId,
    url: obs.url,
  };
  const result = (status: CheckResult['status'], expected: string, actual: string): CheckResult => ({ ...base, status, expected, actual });
  // Report amounts in the currency the page shows.
  const currency = /[€£]/.exec(JSON.stringify(obs.tables) + obs.textExcerpt)?.[0] ?? '$';
  const fmt = (c: number | null) => amount(c, currency);
  const visibleText = `${obs.headings.join(' ')} ${obs.textExcerpt}`.toLowerCase();

  switch (action.checkType) {
    case 'action_had_effect': {
      if (memory.beforeAction === null) return result('error', 'A click or key press to judge', 'Nothing has been clicked yet');
      const changed = visibleState(obs) !== memory.beforeAction;
      return result(changed ? 'pass' : 'fail', 'The last click or key press changes what is on screen', changed ? 'The page changed' : 'Nothing changed');
    }
    case 'line_subtotals_consistent': {
      const table = obs.tables.find((t) => (columns(t)?.subtotal ?? -1) >= 0);
      if (!table) return result('error', 'A line-item table with price, quantity and subtotal columns', 'No such table on the page');
      const cols = columns(table)!;
      const wrong: string[] = [];
      let parsed = 0;
      for (const row of table.rows) {
        const price = parseMoney(row[cols.price] ?? '');
        const qtyText = (row[cols.qty] ?? '').trim();
        const qty = /^-?\d+$/.test(qtyText) ? Number(qtyText) : NaN;
        const sub = parseMoney(row[cols.subtotal] ?? '');
        if (price === null || sub === null || !Number.isFinite(qty)) continue;
        parsed += 1;
        if (price * qty !== sub) wrong.push(`${row[0]}: ${fmt(price)} × ${qty} shown as ${fmt(sub)} (expected ${fmt(price * qty)})`);
      }
      if (table.rows.length === 0) return result('error', 'At least one line item', 'Table has no rows');
      if (parsed === 0) return result('error', 'Line items with readable price, quantity and subtotal', 'No row could be parsed');
      return wrong.length
        ? result('fail', 'Every line subtotal equals unit price × quantity', wrong.join('; '))
        : result('pass', 'Every line subtotal equals unit price × quantity', `${table.rows.length} line(s) consistent`);
    }
    case 'total_equals_sum': {
      const table = lineTable(obs) ?? obs.tables[0];
      if (!table) return result('error', 'A line-item table with a total', 'No table on the page');
      const total = findTotal(table);
      const cols = columns(table);
      if (total === null || !cols) return result('error', 'A total row and subtotal column', 'Total or subtotal column not found');
      const sum = table.rows.reduce((s, r) => {
        if (cols.subtotal >= 0) return s + (parseMoney(r[cols.subtotal] ?? '') ?? 0);
        return s + (parseMoney(r[cols.price] ?? '') ?? 0) * (Number((r[cols.qty] ?? '').trim()) || 0);
      }, 0);
      // When the summary also lists tax or shipping, the grand total must equal the lines plus those.
      const extras = table.footer.filter((r) => /^(tax|vat|shipping|delivery)\b/i.test(r[0] ?? ''));
      const grand = table.footer.find((r) => /^total$/i.test((r[0] ?? '').trim()));
      if (extras.length && grand) {
        const expected = sum + extras.reduce((s, r) => s + (lastMoney(r) ?? 0), 0);
        const shown = lastMoney(grand);
        const itemRow = table.footer.find((r) => /^(item total|sub ?total)/i.test(r[0] ?? ''));
        const itemTotal = itemRow ? lastMoney(itemRow) : sum;
        const ok = itemTotal === sum && shown === expected;
        return result(ok ? 'pass' : 'fail', `Item total ${fmt(sum)} and total ${fmt(expected)} including tax and shipping`, `Item total shown ${fmt(itemTotal)}, total shown ${fmt(shown)}`);
      }
      return total === sum
        ? result('pass', `Total equals sum of subtotals (${fmt(sum)})`, `Total shown ${fmt(total)}`)
        : result('fail', `Total equals sum of subtotals (${fmt(sum)})`, `Total shown ${fmt(total)}`);
    }
    case 'search_results_match': {
      const q = (action.params.query ?? searchBoxValue(obs) ?? '').trim();
      if (!q) return result('error', 'A search query', 'No query supplied or visible');
      if (!memory.catalogNames) return result('error', 'An unfiltered catalog observed earlier in the run', 'Catalog not observed yet');
      const expected = memory.catalogNames.filter((n) => n.toLowerCase().includes(q.toLowerCase())).sort();
      const actual = [...obs.listItems].sort();
      const same = expected.length === actual.length && expected.every((n, i) => n === actual[i]);
      return result(same ? 'pass' : 'fail', `Results for "${q}": ${expected.join(', ') || '(none)'}`, `Shown: ${actual.join(', ') || '(none)'}`);
    }
    case 'submission_rejected':
    case 'submission_accepted': {
      // v2: a verdict needs positive evidence. Without a before/after pair the check cannot judge.
      const wantReject = action.checkType === 'submission_rejected';
      const expected = wantReject ? 'The submission is refused with a visible message' : `The submission is accepted${action.params.text ? ` and "${action.params.text}" is shown` : ''}`;
      if (!memory.beforeState || !memory.currentState) {
        // No snapshot pair: judge only from messages on screen, and only when they point one way.
        const tone = (text: string) => toneOf({ text, errorStyled: false, successStyled: false });
        const errors = obs.alerts.filter((a) => tone(a) === 'error');
        const successes = [...obs.headings, ...obs.alerts].filter((t) => tone(t) === 'success');
        if (action.params.text && visibleText.includes(action.params.text.toLowerCase())) successes.push(action.params.text);
        if (errors.length && !successes.length) return result(wantReject ? 'pass' : 'fail', expected, `Visible message: "${errors[0]}" (no before/after comparison)`);
        if (successes.length && !errors.length) return result(wantReject ? 'fail' : 'pass', expected, `Visible message: "${successes[0]}" (no before/after comparison)`);
        return result('inconclusive', expected, errors.length ? 'Both error and success messages are shown' : 'No before-and-after page state and no message pointing either way');
      }
      const o = assessSubmission(memory.beforeState, memory.currentState, { expectText: action.params.text });
      if (o.verdict === 'rejected') return result(wantReject ? 'pass' : 'fail', expected, o.summary);
      if (o.verdict === 'accepted') return result(wantReject ? 'fail' : 'pass', expected, o.summary);
      return result('inconclusive', expected, o.summary);
    }
    case 'text_visible': {
      const needle = action.params.text;
      if (!needle) return result('error', 'Text to look for', 'No text parameter');
      const inText = visibleText.includes(needle.toLowerCase());
      const field = inText ? undefined : fieldShowing(obs, needle.toLowerCase());
      const found = inText ? 'Text found' : field ? `Text found in the "${field.name}" field` : null;
      return result(found ? 'pass' : 'fail', `"${needle}" is visible`, found ?? `Not found on ${pathOf(obs.url)}`);
    }
    case 'text_absent': {
      const needle = action.params.text?.toLowerCase();
      if (!needle) return result('error', 'Text that should be gone', 'No text parameter');
      const found = visibleText.includes(needle) || obs.listItems.some((n) => n.toLowerCase().includes(needle));
      return result(found ? 'fail' : 'pass', `"${action.params.text}" is not shown`, found ? `Still shown on ${pathOf(obs.url)}` : 'Not shown');
    }
    case 'list_order': {
      const order = /^(name|price)_(asc|desc)$/.exec(action.params.text ?? '');
      if (!order) return result('error', 'An order: name_asc, name_desc, price_asc or price_desc', `Got "${action.params.text ?? ''}"`);
      const byPrice = order[1] === 'price';
      const shown: Array<string | number> = byPrice ? (obs.listPrices ?? []).map((p) => parseMoney(p) ?? NaN) : obs.listItems;
      if (shown.length < 2 || shown.some((v) => Number.isNaN(v))) return result('error', 'At least two listed items to order', `${shown.length} readable`);
      const sorted = [...shown].sort((a, b) => (typeof a === 'number' ? a - (b as number) : a.localeCompare(b as string)));
      if (order[2] === 'desc') sorted.reverse();
      const show = (xs: Array<string | number>) => xs.map((v) => (typeof v === 'number' ? fmt(v) : v)).join(', ');
      const ok = sorted.every((v, i) => v === shown[i]);
      return result(ok ? 'pass' : 'fail', `Ordered by ${order[1]} ${order[2] === 'asc' ? 'ascending' : 'descending'}: ${show(sorted)}`, `Shown: ${show(shown)}`);
    }
    case 'quantity_changed_by': {
      const want = Number((action.params.text ?? '').replace(/^\+/, ''));
      if (!Number.isInteger(want)) return result('error', 'A step such as +1 or -1', `Got "${action.params.text ?? ''}"`);
      const b = memory.beforeState;
      const a = memory.currentState;
      if (!b || !a) return result('inconclusive', `Quantity changes by ${want}`, 'No before-and-after state');
      const item = memory.lastTargetItem ?? '';
      const name = (memory.lastTargetName ?? '').toLowerCase();
      const changed = b.quantities.filter((q) => a.quantities.some((x) => x.item === q.item && x.value !== q.value));
      const before =
        (item ? b.quantities.find((q) => q.item === item) : undefined) ??
        b.quantities.find((q) => q.item && name.includes(q.item.toLowerCase())) ??
        (changed.length === 1 ? changed[0] : undefined) ??
        (b.quantities.length === 1 ? b.quantities[0] : undefined);
      const after = a.quantities.find((q) => q.item === (before?.item ?? item)) ?? (a.quantities.length === 1 ? a.quantities[0] : undefined);
      if (!before || !after) return result('inconclusive', `Quantity changes by ${want}`, 'The quantity could not be read before and after');
      const step = after.value - before.value;
      return result(step === want ? 'pass' : 'fail', `${before.item || 'Quantity'}: ${before.value} → ${before.value + want}`, `${before.value} → ${after.value}`);
    }
    case 'field_retains_value': {
      const want = action.params.text ?? memory.lastFill?.value;
      const fieldName = memory.lastFill?.field;
      if (!want || !memory.currentState) return result('error', 'A typed value to look for', 'Nothing typed yet');
      const field = memory.currentState.fields.find((f) => f.name === fieldName) ?? memory.currentState.fields.find((f) => f.value === want);
      if (!field) return result('inconclusive', `A field shows "${want}"`, `The field "${fieldName ?? '?'}" is not on this page`);
      return result(field.value === want ? 'pass' : 'fail', `"${field.name}" shows "${want}"`, field.value ? `Shows "${field.value}"` : 'The field is empty');
    }
    case 'no_layout_issues': {
      const issues = (memory.layoutIssues ?? []).filter((i) => i.level === 'violation' && i.kind !== 'accessibility');
      return result(issues.length ? 'fail' : 'pass', `Nothing cut off, overlapping, broken or scrolling sideways at ${obs.viewport.width}px`, issues.length ? issues.slice(0, 4).map((i) => `${i.rule}: ${i.element} (${i.detail})`).join('; ') : 'No measurable layout problem');
    }
    case 'accessibility_scan': {
      if (!memory.a11yIssues) return result('error', 'An accessibility scan of this page', 'The scan could not run');
      const serious = memory.a11yIssues.filter((i) => i.impact === 'critical' || i.impact === 'serious');
      return result(serious.length ? 'fail' : 'pass', 'No serious or critical automated accessibility violations (not a WCAG conformance claim)', serious.length ? serious.slice(0, 4).map((i) => `${i.rule} ×${i.count}`).join('; ') : `${memory.a11yIssues.length} minor issue(s)`);
    }
    case 'url_contains': {
      const needle = action.params.text;
      if (!needle) return result('error', 'URL fragment', 'No text parameter');
      return result(obs.url.includes(needle) ? 'pass' : 'fail', `URL contains "${needle}"`, pathOf(obs.url));
    }
    case 'no_console_errors':
      return memory.consoleErrors.length === 0
        ? result('pass', 'No console errors during the run so far', 'None recorded')
        : result('fail', 'No console errors during the run so far', unique(memory.consoleErrors).slice(0, 5).join(' | '));
    case 'no_failed_requests':
      return memory.networkFailures.length === 0
        ? result('pass', 'No failed network requests so far', 'None recorded')
        : result('fail', 'No failed network requests so far', unique(memory.networkFailures).slice(0, 5).join(' | '));
    case 'no_horizontal_overflow':
      return obs.horizontalOverflowPx <= 1
        ? result('pass', `No horizontal scrolling at ${obs.viewport.width}px`, 'Content fits the viewport')
        : result('fail', `No horizontal scrolling at ${obs.viewport.width}px`, `Content overflows by ${obs.horizontalOverflowPx}px`);
    case 'order_total_matches_cart': {
      const m = /order total[^$€£\d-]*(-?[$€£]?\s?[\d,]+\.\d{2})/i.exec(obs.textExcerpt);
      const shown = m ? parseMoney(m[1]!) : null;
      if (shown === null) return result('error', 'An order total on the page', 'No order total found');
      if (memory.lastCartTotalCents === null) return result('error', 'A cart total observed earlier', 'Cart total not observed');
      return result(
        shown === memory.lastCartTotalCents ? 'pass' : 'fail',
        `Order total equals the last cart total (${fmt(memory.lastCartTotalCents)})`,
        `Order total shown ${fmt(shown)}`,
      );
    }
  }
}

function unique(xs: string[]): string[] {
  return [...new Set(xs)];
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}
