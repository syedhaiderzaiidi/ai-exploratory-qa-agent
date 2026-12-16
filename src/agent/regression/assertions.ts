/**
 * Local checks over what the page really shows. The model chooses a check; only
 * this code decides whether it holds. It sees unmasked values, the model does not.
 */
export interface Row {
  cells: string[];
  text: string;
}

export interface View {
  headers: string[];
  /** Records as displayed; a grouped table (for example by stage) has one group per heading. */
  groups: Array<{ label: string; rows: Row[] }>;
  options: string[];
  text: string;
}

export const ASSERTIONS = [
  'rows_count',
  'every_row_matches_any',
  'every_row_matches_all',
  'rows_sorted',
  'options_sorted',
  'rows_no_duplicates',
  'options_no_case_duplicates',
  'rows_match_snapshot',
  'options_match_snapshot',
  'text_visible',
  'text_absent',
  'empty_state',
  'field_matches_capture',
  'no_page_errors',
] as const;
export type AssertionKind = (typeof ASSERTIONS)[number];

export interface AssertionRequest {
  assertion: AssertionKind;
  values: string[];
  column: string;
  text: string;
  op: string;
  count: number;
  direction: string;
  valueType: string;
  label: string;
  field: string;
}

export interface AssertionResult {
  assertion: AssertionKind;
  status: 'pass' | 'fail' | 'error' | 'inconclusive';
  expected: string;
  actual: string;
}

export interface Memory {
  snapshots: Map<string, string[]>;
  captures: Map<string, string>;
}

export const newMemory = (): Memory => ({ snapshots: new Map(), captures: new Map() });

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const allRows = (v: View) => v.groups.flatMap((g) => g.rows);
export const rowTexts = (v: View) => allRows(v).map((r) => norm(r.text));
const sample = (xs: string[], n = 4) => xs.slice(0, n).map((x) => `"${x.slice(0, 80)}"`).join(', ') + (xs.length > n ? ` (+${xs.length - n} more)` : '');

export function columnIndex(view: View, column: string): number {
  const wanted = norm(column);
  const exact = view.headers.findIndex((h) => norm(h) === wanted);
  return exact >= 0 ? exact : view.headers.findIndex((h) => norm(h).includes(wanted));
}

const BLANK = /^(|-+|—|–|n\/?a|none|tbd|unknown)$/i;

export function parseValue(raw: string, type: string): number | string | undefined {
  const s = raw.trim();
  if (BLANK.test(s)) return undefined;
  if (type === 'number') {
    const m = /(-?\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|mm|million|b|bn|billion)?/i.exec(s);
    if (!m) return undefined;
    const unit = (m[2] ?? '').toLowerCase();
    const scale = unit.startsWith('k') || unit === 'thousand' ? 1e3 : unit.startsWith('m') ? 1e6 : unit.startsWith('b') ? 1e9 : 1;
    return Number(m[1]!.replace(/,/g, '')) * scale;
  }
  if (type === 'date') {
    const t = Date.parse(s);
    return Number.isNaN(t) ? undefined : t;
  }
  return s;
}

const compare = (a: number | string, b: number | string) =>
  typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'en', { sensitivity: 'base' });

/** Where an ordered list breaks, and whether blanks sit together at one end. */
function sortProblem(raw: string[], type: string, descending: boolean): { problem?: string; populated: number; blanks: string } {
  const values = raw.map((r) => parseValue(r, type));
  const populated = values.flatMap((v, i) => (v === undefined ? [] : [{ v, i }]));
  for (let k = 1; k < populated.length; k++) {
    const d = compare(populated[k - 1]!.v, populated[k]!.v);
    if (descending ? d < 0 : d > 0) return { problem: `"${raw[populated[k - 1]!.i]}" comes before "${raw[populated[k]!.i]}"`, populated: populated.length, blanks: '' };
  }
  const blankAt = values.flatMap((v, i) => (v === undefined ? [i] : []));
  if (!blankAt.length || !populated.length) return { populated: populated.length, blanks: 'no blanks' };
  const first = populated[0]!.i;
  const last = populated.at(-1)!.i;
  if (blankAt.some((i) => i > first && i < last)) return { problem: 'blank values are mixed in between populated values', populated: populated.length, blanks: 'mixed' };
  return { populated: populated.length, blanks: blankAt.every((i) => i < first) ? 'blanks first' : blankAt.every((i) => i > last) ? 'blanks last' : 'blanks at both ends' };
}

export function evaluate(req: AssertionRequest, view: View, memory: Memory, pageErrors: string[] = []): AssertionResult {
  const result = (status: AssertionResult['status'], expected: string, actual: string): AssertionResult => ({ assertion: req.assertion, status, expected, actual });
  const rows = allRows(view);
  const masked = [req.text, req.field, req.column, ...req.values].some((s) => /\[(REDACTED|HIDDEN)\]/.test(s));
  if (masked) return result('error', req.assertion, 'The check used a hidden placeholder as a value; use a value from the test case.');

  let cells = (r: Row) => r.text;
  if (req.column && /^every_row|^rows_sorted/.test(req.assertion)) {
    const i = columnIndex(view, req.column);
    if (i < 0) return result('error', `column "${req.column}"`, `No such column. Columns: ${view.headers.join(' | ') || 'none'}`);
    cells = (r: Row) => r.cells[i] ?? '';
  }

  switch (req.assertion) {
    case 'rows_count': {
      const matching = req.text ? rows.filter((r) => norm(r.text).includes(norm(req.text))) : rows;
      const n = matching.length;
      const ok = req.op === 'gte' ? n >= req.count : req.op === 'lte' ? n <= req.count : n === req.count;
      const sign = req.op === 'gte' ? '≥' : req.op === 'lte' ? '≤' : '=';
      return result(ok ? 'pass' : 'fail', `visible rows${req.text ? ` containing "${req.text}"` : ''} ${sign} ${req.count}`, `${n} of ${rows.length} visible rows`);
    }
    case 'every_row_matches_any':
    case 'every_row_matches_all': {
      const any = req.assertion === 'every_row_matches_any';
      const values = req.values.filter(Boolean);
      const expected = `every visible row${req.column ? ` (${req.column})` : ''} contains ${values.join(any ? ' or ' : ' and ')}`;
      if (!values.length) return result('error', expected, 'No values were given.');
      // An empty list would satisfy "every row" without showing anything.
      if (!rows.length) return result('error', expected, 'There are no visible rows; use empty_state or rows_count.');
      const bad = rows.filter((r) => {
        const hit = (v: string) => norm(cells(r)).includes(norm(v));
        return any ? !values.some(hit) : !values.every(hit);
      });
      return result(bad.length ? 'fail' : 'pass', expected, bad.length ? `${bad.length} of ${rows.length} rows do not: ${sample(bad.map((r) => r.text))}` : `all ${rows.length} rows do`);
    }
    case 'rows_sorted': {
      const descending = req.direction === 'desc';
      const expected = `${req.column || 'rows'} ${descending ? 'descending' : 'ascending'} (${req.valueType || 'text'}) within each group`;
      if (!req.column) return result('error', expected, 'A column is required.');
      const groups = view.groups.filter((g) => g.rows.length).map((g) => ({ label: g.label, ...sortProblem(g.rows.map(cells), req.valueType, descending) }));
      const broken = groups.filter((g) => g.problem);
      if (broken.length) return result('fail', expected, broken.map((g) => `${g.label || 'list'}: ${g.problem}`).join('; ').slice(0, 500));
      if (!groups.some((g) => g.populated >= 2)) return result('inconclusive', expected, 'Fewer than two populated values in any group.');
      return result('pass', expected, groups.map((g) => `${g.label || 'list'}: ${g.populated} ordered, ${g.blanks}`).join('; ').slice(0, 500));
    }
    case 'options_sorted': {
      const expected = `options in ${req.direction === 'desc' ? 'reverse ' : ''}alphabetical order`;
      if (view.options.length < 2) return result('error', expected, 'Fewer than two options are visible; open the dropdown first.');
      const found = sortProblem(view.options, 'text', req.direction === 'desc');
      return result(found.problem ? 'fail' : 'pass', expected, found.problem ?? `${view.options.length} options in order`);
    }
    case 'rows_no_duplicates': {
      const texts = rowTexts(view);
      if (!texts.length) return result('error', 'no duplicate rows', 'There are no visible rows.');
      const twice = [...new Set(texts.filter((t, i) => texts.indexOf(t) !== i))];
      return result(twice.length ? 'fail' : 'pass', 'no duplicate rows', twice.length ? `repeated: ${sample(twice)}` : `${texts.length} distinct rows`);
    }
    case 'options_no_case_duplicates': {
      const expected = 'no two options differ only in capitalization or spacing';
      if (!view.options.length) return result('error', expected, 'No options are visible; open the dropdown first.');
      const byKey = new Map<string, string[]>();
      for (const o of view.options) {
        const key = o.toLowerCase().replace(/[\s_-]+/g, '');
        byKey.set(key, [...(byKey.get(key) ?? []), o]);
      }
      const clashes = [...byKey.values()].filter((v) => v.length > 1).map((v) => v.join(' / '));
      return result(clashes.length ? 'fail' : 'pass', expected, clashes.length ? sample(clashes) : `${view.options.length} distinct options`);
    }
    case 'rows_match_snapshot':
    case 'options_match_snapshot': {
      const before = memory.snapshots.get(req.label);
      const expected = `same ${req.assertion.startsWith('rows') ? 'rows' : 'options'} as snapshot "${req.label}"`;
      if (!before) return result('error', expected, 'That snapshot was never taken.');
      const now = req.assertion === 'rows_match_snapshot' ? rowTexts(view) : view.options.map(norm);
      const missing = before.filter((x) => !now.includes(x));
      const added = now.filter((x) => !before.includes(x));
      const same = before.length === now.length && !missing.length && !added.length;
      return result(same ? 'pass' : 'fail', `${expected} (${before.length})`, same ? `${now.length} identical` : `now ${now.length}; missing ${sample(missing) || 'none'}; new ${sample(added) || 'none'}`);
    }
    case 'text_visible':
    case 'text_absent': {
      if (!req.text.trim()) return result('error', req.assertion, 'No text was given.');
      const present = norm(view.text).includes(norm(req.text));
      const wantPresent = req.assertion === 'text_visible';
      return result(present === wantPresent ? 'pass' : 'fail', `"${req.text}" ${wantPresent ? 'visible' : 'not shown'}`, present ? 'it is on the page' : 'it is not on the page');
    }
    case 'empty_state': {
      const message = /\bno\b[^.\n]{0,40}\b(results?|matches|matching|found|deals?|records?|opportunit)|nothing (found|to show|here)|\bempty\b/i.exec(view.text)?.[0];
      const ok = rows.length === 0 && !!message;
      return result(ok ? 'pass' : 'fail', 'no rows and a message saying so', `${rows.length} visible rows; ${message ? `message "${message}"` : 'no empty-state message'}`);
    }
    case 'field_matches_capture': {
      const stored = memory.captures.get(req.label);
      const expected = `"${req.field}" equals captured "${req.label}"`;
      if (stored === undefined) return result('error', expected, 'That value was never captured.');
      const now = fieldValue(view, req.field);
      if (now === undefined) return result('error', expected, `No field "${req.field}" was found on this page.`);
      return result(norm(now) === norm(stored) ? 'pass' : 'fail', `${expected} ("${stored}")`, `"${now}"`);
    }
    case 'no_page_errors':
      return result(pageErrors.length ? 'fail' : 'pass', 'no console errors or failed requests during this case', pageErrors.length ? sample(pageErrors) : 'none');
  }
}

/** A labelled value: "Industry: Health", a label line followed by its value, or a table column in a one-row table. */
export function fieldValue(view: View, field: string): string | undefined {
  const wanted = norm(field);
  if (!wanted) return undefined;
  const lines = view.text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const [label, ...rest] = lines[i]!.split(/:|\t/);
    if (norm(label!) !== wanted) continue;
    const inline = rest.join(':').trim();
    return inline || lines[i + 1];
  }
  const column = columnIndex(view, field);
  const rows = allRows(view);
  return column >= 0 && rows.length === 1 ? rows[0]!.cells[column] : undefined;
}

/** Runs in the browser: reads the visible records, dropdown choices and text. Self-contained on purpose. */
export function collectView(selectors: { row: string | null; option: string | null }): View {
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const textOf = (el: Element) => clean((el as HTMLElement).innerText);
  const groups: View['groups'] = [];
  let headers: string[] = [];
  if (selectors.row) {
    const rows = Array.from(document.querySelectorAll(selectors.row)).filter(visible);
    groups.push({ label: '', rows: rows.map((r) => ({ cells: Array.from(r.children).map(textOf), text: textOf(r) })) });
  } else {
    for (const table of Array.from(document.querySelectorAll('table,[role=table],[role=grid]')).filter(visible)) {
      const head = Array.from(table.querySelectorAll('thead th,[role=columnheader]')).map(textOf);
      if (head.length > headers.length) headers = head;
      let previous = table.previousElementSibling;
      while (previous && !/^H[1-6]$/.test(previous.tagName)) previous = previous.previousElementSibling;
      let group = { label: clean(table.querySelector('caption')?.textContent ?? previous?.textContent), rows: [] as Row[] };
      groups.push(group);
      for (const row of Array.from(table.querySelectorAll('tbody tr,[role=row]')).filter(visible)) {
        if (row.closest('thead') || row.querySelector('[role=columnheader]')) continue;
        const cells = Array.from(row.querySelectorAll(':scope > td,:scope > th,:scope > [role=cell],:scope > [role=gridcell]'));
        // A single cell across the table is a group heading (or an "nothing found" line), not a record.
        if (cells.length === 1 && (head.length > 1 || (cells[0] as HTMLTableCellElement).colSpan > 1)) {
          group = { label: textOf(row), rows: [] };
          groups.push(group);
          continue;
        }
        group.rows.push({ cells: cells.map(textOf), text: textOf(row) });
      }
    }
  }
  const optionSelector = selectors.option ?? '[role=option],[role=menuitemcheckbox],[role=menuitemradio],[role=listbox] li,select option';
  const options = Array.from(document.querySelectorAll(optionSelector))
    .filter((el) => el.tagName === 'OPTION' || visible(el))
    .map((el) => clean(el.textContent))
    .filter(Boolean);
  return { headers, groups, options, text: document.body.innerText };
}
