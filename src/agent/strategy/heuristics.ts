import type { FieldState, PageState } from '../oracles/state.ts';
import { pageKind } from '../oracles/invariants.ts';

/**
 * A catalogue of senior-tester heuristics, chosen per page from what the page
 * actually offers. Selection is adaptive: a heuristic applies only when its
 * preconditions are visible, scores by risk and value, and drops out once tried
 * on that kind of page. Nothing here names an application.
 */

export interface PageFeatures {
  kind: ReturnType<typeof pageKind>;
  forms: number;
  password: boolean;
  email: boolean;
  numeric: boolean;
  required: boolean;
  limitedText: boolean;
  textFields: number;
  search: boolean;
  items: number;
  money: boolean;
  quantities: boolean;
  sortOrFilter: boolean;
  pagination: boolean;
  dialogs: boolean;
  backControl: boolean;
  counters: boolean;
}

export function featuresOf(s: PageState): PageFeatures {
  const text = s.blocks.map((b) => b.text).join(' ');
  const typed = s.fields.filter((f) => !['checkbox', 'radio', 'submit', 'button', 'select', 'hidden'].includes(f.type));
  return {
    kind: pageKind(s),
    forms: s.forms,
    password: s.fields.some((f) => f.type === 'password'),
    email: s.fields.some((f) => f.type === 'email' || /e-?mail/i.test(f.name)),
    numeric: s.fields.some((f) => f.type === 'number' || f.type === 'tel' || /qty|quantity|post ?code|zip|phone|amount/i.test(f.name)),
    required: s.fields.some((f) => f.required),
    limitedText: typed.some((f) => f.maxLength !== undefined && f.maxLength < 200),
    textFields: typed.length,
    search: s.fields.some((f) => f.type === 'search' || /search/i.test(f.name)),
    items: s.quantities.length || s.headings.length,
    money: /[$€£¥₹]\s?\d|\d[.,]\d{2}\s?[€£]/.test(text),
    quantities: s.quantities.length > 0,
    sortOrFilter: s.fields.some((f) => f.tag === 'select' && /sort|order|filter|category/i.test(f.name)) || /\bsort by\b|\bfilter\b/i.test(text),
    pagination: /\b(next|previous|page \d+ of|load more)\b/i.test(text),
    dialogs: s.dialogs.length > 0,
    backControl: /\b(back|previous|edit)\b/i.test(text),
    counters: s.counters.length > 0,
  };
}

export type Technique =
  | 'positive'
  | 'negative'
  | 'boundary'
  | 'equivalence'
  | 'state-transition'
  | 'decision-table'
  | 'risk'
  | 'error-guessing'
  | 'data-integrity'
  | 'navigation'
  | 'responsive'
  | 'accessibility'
  | 'visual';

export interface Heuristic {
  id: string;
  technique: Technique;
  /** 1 (low) to 3 (high): how bad a miss would be. */
  risk: number;
  /** 1 to 3: how often this finds something per action spent. */
  yield: number;
  applies: (f: PageFeatures) => boolean;
  /** One-line charter shown to the explorer. */
  charter: string;
  /** Runs without the model (audit or invariant), so the explorer need not spend steps on it. */
  automatic?: boolean;
}

export const HEURISTICS: Heuristic[] = [
  { id: 'form-negative', technique: 'negative', risk: 3, yield: 3, applies: (f) => f.forms > 0 && f.textFields > 0, charter: 'Submit the form with one invalid value at a time (empty required, wrong format) and judge the refusal and the recovery.' },
  { id: 'form-positive', technique: 'positive', risk: 3, yield: 2, applies: (f) => f.forms > 0, charter: 'Submit fully valid realistic data, including legitimate variants (accents, hyphens, spaces in phone numbers, long names) and confirm completion evidence.' },
  { id: 'boundary-length', technique: 'boundary', risk: 2, yield: 3, applies: (f) => f.textFields > 0, charter: 'Type values at, just below and above the apparent length limits and check the field keeps exactly what was typed.', automatic: true },
  { id: 'equivalence-format', technique: 'equivalence', risk: 2, yield: 2, applies: (f) => f.email || f.numeric, charter: 'Try one value from each input class: valid, malformed, letters in numeric fields, international formats.' },
  { id: 'cross-field', technique: 'decision-table', risk: 2, yield: 2, applies: (f) => f.textFields >= 3 || f.password, charter: 'Combine conditions (valid email + weak password, mismatched confirmations) and check each combination is judged on its own merits.' },
  { id: 'password-rules', technique: 'error-guessing', risk: 2, yield: 2, applies: (f) => f.password, charter: 'Check password rules are shown before submitting, the value is masked, and a weak password is refused with a clear message.' },
  { id: 'error-recovery', technique: 'state-transition', risk: 3, yield: 2, applies: (f) => f.forms > 0, charter: 'After a refusal, correct the input and resubmit: entered data must survive the error and the second attempt must work.' },
  { id: 'duplicate-submit', technique: 'error-guessing', risk: 3, yield: 2, applies: (f) => f.forms > 0 || f.kind === 'checkout' || f.quantities, charter: 'Double-click submit or add controls once and verify exactly one effect.' },
  { id: 'data-retention', technique: 'data-integrity', risk: 3, yield: 3, applies: (f) => f.textFields > 0, charter: 'Fill fields, move focus away, go back and forward, and confirm nothing typed is lost.', automatic: true },
  { id: 'back-forward-refresh', technique: 'navigation', risk: 2, yield: 2, applies: (f) => f.backControl || f.kind === 'checkout' || f.kind === 'cart', charter: 'Use the page’s Back/Edit controls and the browser back and reload: state should be kept or deliberately cleared, never half-lost.' },
  { id: 'quantity-controls', technique: 'state-transition', risk: 3, yield: 3, applies: (f) => f.quantities, charter: 'Use each increase and decrease control once and confirm the quantity, line amount, totals and header count each move by exactly one step.', automatic: true },
  { id: 'money-consistency', technique: 'risk', risk: 3, yield: 3, applies: (f) => f.money, charter: 'Compare amounts across lines, subtotal, shipping, tax, discount and total, and across pages; they must agree to the cent.', automatic: true },
  { id: 'empty-state', technique: 'equivalence', risk: 2, yield: 2, applies: (f) => f.kind === 'cart' || f.search || f.items > 0, charter: 'Reach the empty state (no results, empty basket) and check it explains itself and offers a way on.' },
  { id: 'destructive-confirmation', technique: 'error-guessing', risk: 2, yield: 2, applies: (f) => f.kind === 'cart' || f.quantities, charter: 'Find controls that discard data (empty, remove all) and check they are not the most prominent action and ask for confirmation.' },
  { id: 'search-behaviour', technique: 'equivalence', risk: 2, yield: 3, applies: (f) => f.search, charter: 'Search with an exact name, a partial word, different case, a long query and nonsense; check results, the no-results message and that the query stays in the box.' },
  { id: 'sort-filter', technique: 'decision-table', risk: 2, yield: 2, applies: (f) => f.sortOrFilter, charter: 'Apply each sort and filter, then combine them; check order and membership and that the choice survives navigation.' },
  { id: 'pagination', technique: 'boundary', risk: 1, yield: 2, applies: (f) => f.pagination, charter: 'Visit the first and last page and step past the ends; no item should repeat or vanish.' },
  { id: 'loading-feedback', technique: 'risk', risk: 2, yield: 2, applies: (f) => f.forms > 0 || f.quantities, charter: 'After each action check that any spinner stops and the result is stated.', automatic: true },
  { id: 'link-destinations', technique: 'navigation', risk: 2, yield: 2, applies: () => true, charter: 'Follow header, breadcrumb and in-item links and check each lands where its words promise.' },
  { id: 'business-rules', technique: 'decision-table', risk: 3, yield: 2, applies: (f) => f.money || f.kind === 'checkout', charter: 'Exercise each stated rule at its threshold (free shipping limit, maximum quantity, discount condition) on both sides.' },
  { id: 'content-consistency', technique: 'visual', risk: 1, yield: 2, applies: (f) => f.items > 0, charter: 'Compare the same item on the list, detail and basket views: name, picture, price and wording must agree; look for typos.' },
  { id: 'keyboard', technique: 'accessibility', risk: 2, yield: 2, applies: () => true, charter: 'Operate the page with the keyboard only: every control reachable, focus visible, dialogs keep focus.', automatic: true },
  { id: 'accessibility-scan', technique: 'accessibility', risk: 2, yield: 3, applies: () => true, charter: 'Names, labels, alt text, contrast and headings.', automatic: true },
  { id: 'responsive', technique: 'responsive', risk: 2, yield: 2, applies: () => true, charter: 'At phone width, repeat the critical workflow: controls visible, nothing scrolls sideways, targets large enough.' },
  { id: 'visual-layout', technique: 'visual', risk: 1, yield: 2, applies: () => true, charter: 'Clipped text, overlapping or hidden controls, broken or duplicated pictures.', automatic: true },
  { id: 'dialog-behaviour', technique: 'accessibility', risk: 2, yield: 1, applies: (f) => f.dialogs, charter: 'Open and close each dialog with mouse and Escape; focus moves in and returns.' },
];

export interface Selection {
  heuristic: Heuristic;
  score: number;
}

/**
 * Applicable heuristics for this page, not yet tried on this kind of page,
 * highest risk × yield first. Automatic ones are left to the audits.
 */
export function selectHeuristics(f: PageFeatures, tried: Set<string>, limit = 4, includeAutomatic = false): Selection[] {
  return HEURISTICS.filter((h) => (includeAutomatic || !h.automatic) && h.applies(f) && !tried.has(`${h.id}@${f.kind}`))
    .map((h) => ({ heuristic: h, score: h.risk * h.yield + (f.kind === 'checkout' || f.kind === 'cart' ? 1 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export interface Probe {
  label: string;
  value: string;
  /** What a reasonable application does with it. 'either' means the requirement decides. */
  expect: 'keep' | 'reject' | 'either';
}

/** Boundary and equivalence values derived from a field's own attributes. */
export function probeValues(f: FieldState): Probe[] {
  const out: Probe[] = [];
  const pad = (n: number) => 'Exploratory boundary value abcdefghijklmnopqrstuvwxyz0123456789'.repeat(4).slice(0, Math.max(1, n));
  if (f.maxLength !== undefined && f.maxLength > 0 && f.maxLength < 500) {
    out.push({ label: `at limit (${f.maxLength})`, value: pad(f.maxLength), expect: 'keep' });
    out.push({ label: `over limit (${f.maxLength + 1})`, value: pad(f.maxLength + 1), expect: 'either' });
  } else if (['text', 'search', 'textarea', 'email', 'tel', 'url'].includes(f.type)) {
    out.push({ label: 'long realistic value (40)', value: pad(40), expect: 'keep' });
  }
  if (f.minLength !== undefined && f.minLength > 1) out.push({ label: `below minimum (${f.minLength - 1})`, value: pad(f.minLength - 1), expect: 'reject' });
  if (f.required) out.push({ label: 'whitespace only', value: '   ', expect: 'reject' });
  if (f.type === 'email' || /e-?mail/i.test(f.name)) {
    out.push({ label: 'missing domain dot', value: 'user@example', expect: 'reject' }, { label: 'plus addressing', value: 'first.last+tag@example.com', expect: 'keep' });
  }
  if (/name/i.test(f.name)) out.push({ label: 'accented and hyphenated', value: "Zoë Ångström-O'Neill", expect: 'keep' });
  if (/phone|tel|mobile/i.test(f.name) || f.type === 'tel') out.push({ label: 'international with spaces', value: '+44 20 7946 0958', expect: 'keep' });
  if (/post ?code|zip|postal/i.test(f.name)) out.push({ label: 'alphanumeric postcode', value: 'SW1A 1AA', expect: 'either' }, { label: 'leading zero', value: '01234', expect: 'keep' });
  if (f.type === 'number') {
    if (f.min !== undefined) out.push({ label: `below min (${f.min})`, value: String(Number(f.min) - 1), expect: 'reject' });
    if (f.max !== undefined) out.push({ label: `above max (${f.max})`, value: String(Number(f.max) + 1), expect: 'reject' });
  }
  return out;
}
