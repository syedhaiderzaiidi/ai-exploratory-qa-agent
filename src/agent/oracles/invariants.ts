import { checkSummary, crossPageTotal, currencyOf, lastMoneyMinor, roleOfLabel, type MoneyIssue } from './money.ts';
import { diffStates, pathOf, toneOf, type FieldState, type PageState, type StateDelta } from './state.ts';

/**
 * Generic unexpected-behaviour detection. After every interaction the engine asks
 * the questions an experienced tester asks: what did the user mean to do, what
 * should have changed, what did change, was anything lost, did something
 * unrelated move, was there feedback, is the page consistent with itself.
 *
 * It knows UI conventions (a "+" raises a quantity by one), never a particular
 * application. Its output is a *suspicion*: evidence-backed, but an inferred
 * expectation unless a requirement says so. Nothing here confirms a defect.
 */

export type SuspicionCategory =
  | 'state-change'
  | 'data-loss'
  | 'input-handling'
  | 'feedback'
  | 'loading'
  | 'navigation'
  | 'consistency'
  | 'calculation'
  | 'usability';

export type Strength = 'strong' | 'moderate' | 'weak';

export interface Suspicion {
  /** Failure signature: same behaviour, same component ⇒ same signature. */
  signature: string;
  category: SuspicionCategory;
  title: string;
  expected: string;
  actual: string;
  /** How directly the evidence shows the problem. */
  strength: Strength;
  /** 'inferred' unless a written requirement states the expectation. */
  basis: 'explicit' | 'inferred';
  severity: 'critical' | 'major' | 'minor' | 'trivial';
  url: string;
  evidence: string[];
  /** Index of the step that exposed it, filled in by the runner. */
  step?: number;
}

export interface Interaction {
  kind: 'click' | 'fill' | 'press' | 'navigate' | 'back' | 'reload' | 'double-click';
  target?: { name: string; role: string; item?: string; href?: string; inputType?: string; key?: string };
  value?: string;
  key?: string;
}

export type Intent = 'increment' | 'decrement' | 'add' | 'remove' | 'submit' | 'navigate-back' | 'navigate' | 'clear' | 'other';

export function intentOf(i: Interaction): Intent {
  if (i.kind === 'back') return 'navigate-back';
  if (i.kind === 'navigate') return 'navigate';
  if (i.kind !== 'click' && i.kind !== 'double-click') return i.kind === 'press' && i.key === 'Enter' ? 'submit' : 'other';
  const n = (i.target?.name ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
  if (/^(\+|＋|plus|increase( quantity)?|increment|more|add one|▲|⌃)$/.test(n) || /\b(increase|increment)\b/.test(n)) return 'increment';
  if (/^(-|−|–|minus|decrease( quantity)?|decrement|less|fewer|▼|⌄)$/.test(n) || /\b(decrease|decrement)\b/.test(n)) return 'decrement';
  if (/\b(add to (cart|bag|basket|trolley|order)|^add$|buy now)\b/.test(n) || /^add\b/.test(n)) return 'add';
  if (/\b(remove|delete|discard)\b/.test(n) || /^(×|✕|x)$/.test(n)) return 'remove';
  if (/\b(clear|reset|empty)\b/.test(n)) return 'clear';
  if (/^(back|previous|go back|edit|change|‹|←)\b|\bback\b|← /.test(n)) return 'navigate-back';
  if (i.target?.role === 'link') return 'navigate';
  if (/\b(submit|save|send|continue|next|place order|pay|confirm|sign ?up|register|create|subscribe|apply|log ?in|sign ?in|search|update)\b/.test(n)) return 'submit';
  return 'other';
}

/** What kind of page a state is, from its address and headings. Generic words only. */
export type PageKind = 'cart' | 'checkout' | 'login' | 'signup' | 'account' | 'confirmation' | 'listing' | 'detail' | 'search' | 'home' | 'other';

const KIND_WORDS: Array<[PageKind, RegExp]> = [
  ['confirmation', /\b(confirmation|thank you|order (placed|complete|confirmed)|success)\b/],
  ['checkout', /\b(checkout|delivery|shipping address|payment|review (your )?order)\b/],
  ['cart', /\b(cart|basket|bag|trolley)\b/],
  ['signup', /\b(sign ?up|register|registration|create (an )?account|join)\b/],
  ['login', /\b(log ?in|sign ?in)\b/],
  ['account', /\b(account|profile|my orders)\b/],
  ['search', /\b(search results?|results for)\b/],
  ['listing', /\b(shop|products|catalog(ue)?|all (items|products|collections?)|collection|store|menu)\b/],
];

export function pageKind(s: Pick<PageState, 'url' | 'headings' | 'title'>): PageKind {
  const path = pathOf(s.url).toLowerCase().replace(/[/#_-]+/g, ' ');
  const heads = `${s.headings.slice(0, 2).join(' ')} ${s.title}`.toLowerCase();
  for (const [kind, re] of KIND_WORDS) if (re.test(path)) return kind;
  for (const [kind, re] of KIND_WORDS) if (re.test(heads)) return kind;
  if (/^\s*$/.test(path)) return 'home';
  if (/\b(product|item|p|detail)s?\b/.test(path)) return 'detail';
  return 'other';
}

/** The page a link's own words promise, when they promise one. */
export function promisedKind(linkName: string): PageKind | 'home-or-listing' | null {
  const n = linkName.toLowerCase();
  if (/\b(cart|basket|bag|trolley)\b/.test(n)) return 'cart';
  if (/\bcheckout\b/.test(n)) return 'checkout';
  if (/\b(sign ?up|register|create account)\b/.test(n)) return 'signup';
  if (/\b(log ?in|sign ?in)\b/.test(n)) return 'login';
  if (/\b(home|shop|all (products|items)|continue shopping|back to (shop|products|store|catalog)|catalog(ue)?)\b/.test(n) || /^(←\s*)?all\b/.test(n)) return 'home-or-listing';
  return null;
}

const CART_LABEL = /\b(cart|basket|bag|trolley|items?)\b/i;

export interface EngineOptions {
  /** How long a busy indicator may stay before it counts as never finishing. */
  loadingLimitMs: number;
}

export class InvariantEngine {
  private readonly lastValues = new Map<string, Map<string, { value: string; name: string }>>();
  private readonly totals: Array<{ kind: PageKind; where: string; minor: number }> = [];
  private readonly vocabulary = new Map<string, Set<string>>();
  private readonly seen = new Set<string>();
  readonly found: Suspicion[] = [];
  private readonly opts: EngineOptions;

  constructor(opts: Partial<EngineOptions> = {}) {
    this.opts = { loadingLimitMs: 8000, ...opts };
  }

  private add(s: Suspicion): Suspicion | null {
    if (this.seen.has(s.signature)) return null;
    this.seen.add(s.signature);
    this.found.push(s);
    return s;
  }

  /** Record a state seen without an action (first load, or a re-observation). */
  observe(state: PageState): Suspicion[] {
    this.remember(state);
    return this.consistency(state);
  }

  afterAction(i: Interaction, before: PageState, after: PageState, waitedMs = 0): Suspicion[] {
    const d = diffStates(before, after);
    const out: Array<Suspicion | null> = [];
    const intent = intentOf(i);
    const url = after.url;
    const who = (i.target?.name ?? i.kind).slice(0, 60);
    const sig = (rule: string, extra = '') => `${rule}|${pathOf(url)}|${who.replace(/\d+/g, '#')}|${extra}`;
    const mk = (rule: string, p: Omit<Suspicion, 'signature' | 'url' | 'basis'> & { basis?: Suspicion['basis'] }, extra = '') =>
      out.push(this.add({ basis: 'inferred', ...p, signature: sig(rule, extra), url }));

    /* Quantities move by one, in the right direction, for the right item only. */
    if (intent === 'increment' || intent === 'decrement') {
      const mine = relatedQuantity(i, before, after, d);
      const want = intent === 'increment' ? 1 : -1;
      if (mine) {
        const step = mine.after - mine.before;
        if (step !== want && !(intent === 'decrement' && mine.before <= 1 && step === 0)) {
          mk('quantity-step', {
            category: 'state-change',
            title: `"${who}" changed the quantity by ${step >= 0 ? '+' : ''}${step} instead of ${want > 0 ? '+1' : '−1'}`,
            expected: `Quantity ${mine.before} → ${mine.before + want}`,
            actual: `Quantity ${mine.before} → ${mine.after}`,
            strength: Math.sign(step) !== want ? 'strong' : 'moderate',
            severity: 'major',
            evidence: [`Item "${mine.item || 'the only quantity on the page'}"`],
          });
        }
      } else if (d.unchanged && !before.disabledButtons.some((b) => b && who.startsWith(b))) {
        mk('dead-control', { category: 'feedback', title: `"${who}" did nothing`, expected: 'The quantity changes', actual: 'Nothing visible changed', strength: 'moderate', severity: 'major', evidence: [] });
      }
      const others = d.quantityChanges.filter((q) => mine && q.item !== mine.item);
      if (others.length) {
        mk('unrelated-quantity', {
          category: 'state-change',
          title: `Changing one quantity also changed ${others.map((o) => `"${o.item}"`).join(', ')}`,
          expected: 'Only the chosen item changes',
          actual: others.map((o) => `${o.item}: ${o.before} → ${o.after}`).join('; '),
          strength: 'strong',
          severity: 'major',
          evidence: [],
        });
      }
    }

    /* One add adds one (or the chosen quantity), and the counters follow. */
    if (intent === 'add' || intent === 'remove') {
      const counters = d.counterChanges.filter((c) => CART_LABEL.test(c.label));
      const cartCounters = before.counters.filter((c) => CART_LABEL.test(c.label));
      const chosen = Number(before.fields.find((f) => /qty|quantity/i.test(`${f.key} ${f.name}`) && /^\d+$/.test(f.value))?.value ?? '1') || 1;
      const want = intent === 'add' ? chosen * (i.kind === 'double-click' ? 2 : 1) : null;
      for (const c of counters) {
        const step = c.after - c.before;
        if (want !== null && step !== want && step > 0) {
          mk('add-count', {
            category: 'state-change',
            title: `One "${who}" raised "${c.label}" by ${step}`,
            expected: `"${c.label}" rises by ${want}`,
            actual: `${c.before} → ${c.after}`,
            strength: 'strong',
            severity: 'major',
            evidence: [],
          }, c.label);
        }
        if (intent === 'remove' && step > 0) {
          mk('remove-count', { category: 'state-change', title: `Removing raised "${c.label}"`, expected: `"${c.label}" falls`, actual: `${c.before} → ${c.after}`, strength: 'strong', severity: 'major', evidence: [] });
        }
      }
      const otherFeedback = d.appeared.length > 0 || d.quantityChanges.length > 0 || d.pathChanged || d.dialogsOpened.length > 0;
      if (cartCounters.length && !counters.length && otherFeedback && intent === 'add') {
        mk('counter-stale', {
          category: 'consistency',
          title: `"${cartCounters[0]!.label}" did not change after "${who}"`,
          expected: `The "${cartCounters[0]!.label}" count follows the change`,
          actual: `Stayed at ${cartCounters[0]!.value} while the page reported a change`,
          strength: 'moderate',
          severity: 'minor',
          evidence: d.appeared.slice(0, 2).map((b) => `New: "${b.text.slice(0, 80)}"`),
        });
      }
      const line = d.quantityChanges.find((q) => i.target?.item && q.item === i.target.item);
      if (line && want !== null && line.after - line.before !== want && line.after > line.before) {
        mk('add-line', { category: 'state-change', title: `One "${who}" added ${line.after - line.before} of "${line.item}"`, expected: `+${want}`, actual: `${line.before} → ${line.after}`, strength: 'strong', severity: 'major', evidence: [] });
      }
    }

    /* Feedback for actions that change something. */
    // Submitting edits that the page then shows as its own values is a response, even if nothing else moved.
    const committed = before.fields.some((f) => f.dirty) && after.fields.filter((f) => f.dirty).length < before.fields.filter((f) => f.dirty).length;
    const wasDisabled = before.disabledButtons.some((b) => b && who.startsWith(b));
    if ((intent === 'add' || intent === 'remove' || intent === 'submit' || intent === 'clear') && d.unchanged && !after.busy.length && !committed && !wasDisabled) {
      mk('no-feedback', {
        category: 'feedback',
        title: `No visible response to "${who}"`,
        expected: 'The page confirms the action or explains why not',
        actual: 'Nothing a user can see changed',
        strength: 'moderate',
        severity: 'minor',
        evidence: [],
      });
    }

    /* Busy indicators finish. Only blame this action for newly appeared busy indicators, not ones already stuck. */
    const newBusy = after.busy.filter((b) => !before.busy.includes(b));
    if (newBusy.length && waitedMs >= this.opts.loadingLimitMs) {
      mk('loading-stuck', {
        category: 'loading',
        title: `Loading indicator still visible ${Math.round(waitedMs / 1000)} s after "${who}"`,
        expected: `The action completes within ${Math.round(this.opts.loadingLimitMs / 1000)} s and says so`,
        actual: `Still showing ${newBusy.slice(0, 2).join(', ')}`,
        strength: 'strong',
        severity: 'major',
        evidence: [],
      });
    }

    /* What was typed stays typed. */
    if (i.kind === 'fill' && typeof i.value === 'string') {
      const f = fieldNamed(after, i.target?.name);
      if (f) for (const s of retention(f, i.value, after)) mk(s.rule, s.body, f.key);
    }
    for (const c of d.fieldChanges) {
      // Values that vanish without being asked to (focus moved, a control was used, the page re-rendered).
      // Following a link or changing the address loads a new document: fields starting empty there is normal.
      if (d.urlChanged || i.target?.href || i.kind === 'navigate' || i.kind === 'reload') break;
      // Cut short once the user moved on (on blur): what was typed is silently lost.
      const touched = i.kind === 'fill' && fieldNamed(after, i.target?.name)?.key === c.key;
      if (c.before && c.after && !touched && c.after.length < c.before.length && c.before.startsWith(c.after)) {
        const f = after.fields.find((x) => x.key === c.key);
        if (f && f.type !== 'password') mk('truncated', truncated(f, c.before, c.after.length, after).body, f.key);
        continue;
      }
      if (c.before && !c.after && intent !== 'clear' && intent !== 'submit' && !(i.kind === 'fill' && fieldNamed(after, i.target?.name)?.key === c.key)) {
        mk('value-lost', {
          category: 'data-loss',
          title: `"${c.name}" was emptied by ${i.kind === 'press' ? `pressing ${i.key}` : `"${who}"`}`,
          expected: `"${c.name}" keeps "${c.before.slice(0, 40)}"`,
          actual: `"${c.name}" is empty`,
          strength: 'strong',
          severity: 'major',
          evidence: [],
        }, c.key);
      }
    }
    // Returning to a form: what was entered before should still be there (browsers and SPAs normally keep it).
    if ((intent === 'navigate-back' || i.kind === 'back') && d.pathChanged) {
      const kept = this.lastValues.get(pathOf(after.url));
      if (kept) {
        const lost = after.fields.filter((f) => kept.get(f.key)?.value && !f.value && f.type !== 'password');
        if (lost.length) {
          mk('back-lost', {
            category: 'data-loss',
            title: `Going back with "${who}" emptied ${lost.length} field(s) entered earlier`,
            expected: 'Entered details are still there when the user goes back to change them',
            actual: `Empty: ${lost.map((f) => f.name).slice(0, 5).join(', ')}`,
            strength: 'moderate',
            severity: 'major',
            evidence: lost.slice(0, 3).map((f) => `"${f.name}" previously "${kept.get(f.key)!.value.slice(0, 40)}"`),
          });
        }
      }
    }

    /* Links go where their words say. */
    if (i.target?.role === 'link' && d.pathChanged) {
      const promised = promisedKind(i.target.name);
      const landed = pageKind(after);
      const wrong =
        promised === 'home-or-listing' ? ['cart', 'checkout', 'login', 'signup', 'confirmation'].includes(landed) : promised && landed !== 'other' && landed !== promised && !(promised === 'checkout' && landed === 'login');
      if (wrong) {
        mk('link-destination', {
          category: 'navigation',
          title: `"${who}" opened a ${landed} page`,
          expected: `A ${promised === 'home-or-listing' ? 'home or product listing' : promised} page`,
          actual: `${pathOf(after.url)} ("${after.headings[0] ?? after.title}")`,
          strength: 'moderate',
          severity: 'major',
          evidence: [`From ${pathOf(before.url)}`],
        });
      }
    }

    /* Rules that appear only after a failure. */
    if (intent === 'submit' && !d.pathChanged) {
      for (const b of d.appeared.filter((x) => toneOf(x) === 'error' && /\b(at least|must (contain|include|be)|characters?|uppercase|lowercase|digit|number|symbol)\b/i.test(x.text))) {
        const shownBefore = before.blocks.some((x) => x.text === b.text) || before.fields.some((f) => (f.describedBy ?? '').includes(b.text.slice(0, 30)) || (f.placeholder ?? '').includes(b.text.slice(0, 30)));
        if (!shownBefore) {
          mk('rules-late', {
            category: 'usability',
            title: 'Input rules are explained only after a failed attempt',
            expected: 'Format rules are visible before the user submits',
            actual: `Shown only after submitting: "${b.text.slice(0, 120)}"`,
            strength: 'weak',
            severity: 'minor',
            evidence: [],
          }, b.field ?? '');
        }
      }
    }

    /* Something unrelated moved: a counter changed while navigating or typing. */
    if ((intent === 'navigate' || i.kind === 'fill') && d.counterChanges.length && !d.pathChanged) {
      for (const c of d.counterChanges) {
        mk('unrelated-counter', { category: 'state-change', title: `"${c.label}" changed while ${i.kind === 'fill' ? 'typing' : 'navigating'}`, expected: `"${c.label}" unchanged`, actual: `${c.before} → ${c.after}`, strength: 'moderate', severity: 'minor', evidence: [] }, c.label);
      }
    }

    this.remember(after);
    const consistent = this.consistency(after);
    return [...(out.filter(Boolean) as Suspicion[]), ...consistent];
  }

  /** Remember field values per page (for data-loss checks) and words for things. */
  private remember(s: PageState) {
    const filled = new Map<string, { value: string; name: string }>();
    for (const f of s.fields) if (f.value && !['checkbox', 'radio', 'password', 'search'].includes(f.type)) filled.set(f.key, { value: f.value, name: f.name });
    if (filled.size) this.lastValues.set(pathOf(s.url), filled);
    const words = [...s.headings, ...s.blocks.filter((b) => b.text.length < 40).map((b) => b.text), ...s.counters.map((c) => c.label)].join(' ').toLowerCase();
    for (const [group, re] of SYNONYMS) {
      for (const m of words.matchAll(re)) {
        const set = this.vocabulary.get(group) ?? new Set();
        set.add(m[1]!.replace(/\s+/g, ' '));
        this.vocabulary.set(group, set);
      }
    }
  }

  /** Checks on one state: arithmetic and counters against lines. */
  private consistency(s: PageState): Suspicion[] {
    const out: Array<Suspicion | null> = [];
    const url = s.url;
    const kind = pageKind(s);
    const currency = currencyOf(s.blocks.map((b) => b.text).join(' '));
    const lines = summaryLines(s);
    for (const issue of checkSummary(lines, null, currency)) out.push(this.add(moneySuspicion(issue, url)));
    const total = lines.filter((l) => roleOfLabel(l.label) === 'total').at(-1);
    if (total) {
      const earlier = this.totals.filter((t) => t.kind === 'cart' && t.where !== pathOf(url)).at(-1);
      const addsCharges = lines.some((l) => ['shipping', 'tax', 'discount'].includes(roleOfLabel(l.label)));
      if (earlier && (kind === 'checkout' || kind === 'confirmation')) {
        const issue = crossPageTotal(earlier, { where: pathOf(url), minor: total.minor, addsCharges }, currency);
        if (issue) out.push(this.add(moneySuspicion(issue, url)));
      }
      this.totals.push({ kind, where: pathOf(url), minor: total.minor });
    }
    // Typed-but-unapplied quantities say nothing about the cart yet.
    if (kind === 'cart' && s.quantities.length && !s.unreadableQuantities && !s.quantities.some((q) => q.dirty)) {
      const sum = s.quantities.reduce((a, q) => a + q.value, 0);
      for (const c of s.counters.filter((x) => CART_LABEL.test(x.label))) {
        if (c.value !== sum && c.value !== s.quantities.length) {
          out.push(
            this.add({
              signature: `counter-lines|${c.label}`,
              category: 'consistency',
              title: `"${c.label}" shows ${c.value} while the lines hold ${sum}`,
              expected: `${sum} (sum of quantities) or ${s.quantities.length} (number of lines)`,
              actual: String(c.value),
              strength: 'moderate',
              basis: 'inferred',
              severity: 'minor',
              url,
              evidence: s.quantities.slice(0, 5).map((q) => `${q.item || 'line'} × ${q.value}`),
            }),
          );
        }
      }
    }
    return out.filter(Boolean) as Suspicion[];
  }

  /** Checks that need the whole run: one concept, several names. */
  runLevel(): Suspicion[] {
    const out: Suspicion[] = [];
    for (const [group, words] of this.vocabulary) {
      if (words.size > 1) {
        const s = this.add({
          signature: `terminology|${group}`,
          category: 'usability',
          title: `The same thing is called ${[...words].map((w) => `"${w}"`).join(' and ')}`,
          expected: 'One name for one concept throughout',
          actual: [...words].join(', '),
          strength: 'weak',
          basis: 'inferred',
          severity: 'trivial',
          url: '',
          evidence: [],
        });
        if (s) out.push(s);
      }
    }
    return out;
  }
}

const SYNONYMS: Array<[string, RegExp]> = [
  ['basket', /\b(cart|basket|bag|trolley)\b/g],
  ['sign-in', /\b(sign in|log in|login)\b/g],
  ['sign-up', /\b(sign up|register|create account)\b/g],
];

function moneySuspicion(issue: MoneyIssue, url: string): Suspicion {
  return {
    signature: `money|${pathOf(url)}|${issue.rule}`,
    category: 'calculation',
    title: `Amounts do not add up: ${issue.rule}`,
    expected: issue.expected,
    actual: issue.actual,
    strength: 'strong',
    basis: 'inferred',
    severity: 'major',
    url,
    evidence: [],
  };
}

/** "Label: amount" lines, from short text blocks. */
export function summaryLines(s: PageState): Array<{ label: string; minor: number }> {
  const out: Array<{ label: string; minor: number }> = [];
  for (const b of s.blocks) {
    if (b.text.length > 60) continue;
    const m = /^([A-Za-z][A-Za-z ()%.&-]{1,30}?)\s*:?\s+([-−]?\s?[$€£¥₹]?\s?\d[\d., ]*\s?[$€£¥₹]?(?:\s?[A-Z]{3})?)$/.exec(b.text);
    if (!m) continue;
    const money = lastMoneyMinor(m[2]!);
    if (!money) continue;
    const label = m[1]!.trim();
    if (roleOfLabel(label) === 'other') continue;
    if (!out.some((o) => o.label === label)) out.push({ label, minor: money.minor });
  }
  return out;
}

function fieldNamed(s: PageState, name?: string): FieldState | undefined {
  if (!name) return undefined;
  const bare = name.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return s.fields.find((f) => f.name === bare) ?? s.fields.find((f) => f.name === name) ?? s.fields.find((f) => bare.startsWith(f.name) && f.name.length > 2);
}

function relatedQuantity(i: Interaction, before: PageState, after: PageState, d: StateDelta) {
  if (i.target?.item) {
    const b = before.quantities.find((q) => q.item === i.target!.item);
    const a = after.quantities.find((q) => q.item === i.target!.item);
    if (b && a) return { item: b.item, before: b.value, after: a.value };
  }
  const named = i.target?.name?.toLowerCase() ?? '';
  const byName = before.quantities.find((q) => q.item && named.includes(q.item.toLowerCase()));
  const byNameAfter = byName && after.quantities.find((q) => q.item === byName.item);
  if (byName && byNameAfter) return { item: byName.item, before: byName.value, after: byNameAfter.value };
  if (d.quantityChanges.length === 1) return d.quantityChanges[0]!;
  if (before.quantities.length === 1 && after.quantities.length === 1) return { item: before.quantities[0]!.item, before: before.quantities[0]!.value, after: after.quantities[0]!.value };
  return undefined;
}

const CODE_FIELD = /\b(post ?code|zip|postal|phone|telephone|mobile|tel|card number|iban|account number)\b/i;

/** Did the field keep what was typed? */
function retention(f: FieldState, typed: string, page: PageState): Array<{ rule: string; body: Omit<Suspicion, 'signature' | 'url' | 'basis'> }> {
  const out: Array<{ rule: string; body: Omit<Suspicion, 'signature' | 'url' | 'basis'> }> = [];
  if (f.type === 'number' && CODE_FIELD.test(f.name)) {
    out.push({
      rule: 'numeric-code-field',
      body: {
        category: 'input-handling',
        title: `"${f.name}" is a number field`,
        expected: 'Codes and phone numbers accept letters, spaces, "+" and leading zeros where real values contain them',
        actual: 'type="number" accepts digits only and drops leading zeros',
        strength: 'moderate',
        severity: 'minor',
        evidence: [],
      },
    });
  }
  if (f.type === 'password') {
    const n = Number(/\[(\d+) characters\]/.exec(f.value)?.[1] ?? NaN);
    if (Number.isFinite(n) && n < typed.length) out.push(truncated(f, typed, n, page));
    return out;
  }
  if (['checkbox', 'radio', 'select', 'file', 'date', 'color', 'range'].includes(f.type)) return out;
  const v = f.value;
  if (v === typed || v.trim() === typed.trim()) return out;
  if (v && typed.startsWith(v)) out.push(truncated(f, typed, v.length, page));
  else if (!v && typed) {
    out.push({
      rule: 'fill-dropped',
      body: { category: 'input-handling', title: `"${f.name}" did not keep what was typed`, expected: `"${typed.slice(0, 40)}"`, actual: 'The field is empty', strength: 'moderate', severity: 'minor', evidence: [] },
    });
  }
  return out;
}

function truncated(f: FieldState, typed: string, kept: number, page: PageState) {
  // A limit the page tells the user about is a design decision, not a fault.
  const said = [f.describedBy ?? '', f.placeholder ?? '', ...page.blocks.filter((b) => b.field === f.name).map((b) => b.text)].join(' ');
  const disclosed = new RegExp(`\\b${kept}\\b`).test(said) || /\b(max(imum)?|up to|no more than)\b.*\bcharacters?\b/i.test(said);
  return {
    rule: 'truncated',
    body: {
      category: 'input-handling' as const,
      title: `"${f.name}" cut the entry to ${kept} characters${disclosed ? ' (limit is stated on the page)' : ''}`,
      expected: `"${typed.slice(0, 60)}" (${typed.length} characters) is kept, or the limit is explained`,
      actual: `Kept ${kept} characters${f.maxLength !== undefined ? ` (maxlength=${f.maxLength})` : ''}`,
      strength: (disclosed ? 'weak' : 'moderate') as Strength,
      severity: (disclosed ? 'trivial' : 'minor') as Suspicion['severity'],
      evidence: [],
    },
  };
}
