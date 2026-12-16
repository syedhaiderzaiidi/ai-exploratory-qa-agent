import type { AgentAction, CheckType, Observation, ObservedElement, PlanItem, Requirement, TestPlan } from '../../shared/schemas.ts';
import { CREDENTIAL_PLACEHOLDERS } from '../redact.ts';
import { ZERO_USAGE, type AgentProvider, type DecisionContext, type PlanInput, type ProviderResult } from './types.ts';

/**
 * Deterministic exploration harness — NOT an AI model.
 *
 * It derives test ideas from requirement wording with simple rules, then picks
 * each next action from what the browser currently shows (page type, visible
 * fields, observed catalog, current cart contents, error messages). It is used
 * for offline development, demos and CI so that no paid inference is needed.
 * Its results are reported separately from any live model results.
 */

type Goal = Generator<AgentAction, void, void>;

interface GoalSpec {
  planItem: PlanItem;
  run: () => Goal;
}

const WEAK_PASSWORD = 'not-the-right-password-1';

export class DeterministicProvider implements AgentProvider {
  readonly id = 'deterministic' as const;
  readonly label = 'Deterministic harness (no AI)';
  readonly live = false;
  readonly model = undefined;

  private obs!: Observation;
  private ctx!: DecisionContext;
  private goals: GoalSpec[] = [];
  private current: { spec: GoalSpec; gen: Goal } | null = null;
  private finished = false;
  private requirements: Requirement[] = [];

  async plan(input: PlanInput, _signal?: AbortSignal): Promise<ProviderResult<TestPlan>> {
    this.requirements = input.requirements;
    this.goals = this.buildGoals(input);
    const items = this.goals.map((g) => g.planItem);
    if (items.length === 0) {
      items.push({
        id: 'S01',
        title: 'Explore reachable pages for console and network errors',
        requirementIds: [input.requirements[0]?.id ?? 'REQ-001'],
        technique: 'navigation',
        risk: 'low',
        rationale: 'No rule matched the requirement wording.',
      });
    }
    return { value: { items }, usage: { ...ZERO_USAGE } };
  }

  async decide(ctx: DecisionContext, _signal?: AbortSignal): Promise<ProviderResult<AgentAction>> {
    this.ctx = ctx;
    this.obs = ctx.observation;
    return { value: this.next(), usage: { ...ZERO_USAGE } };
  }

  private next(): AgentAction {
    if (this.finished) return finish('All planned scenarios processed.');
    for (let guard = 0; guard < 50; guard++) {
      if (!this.current) {
        const spec = this.goals.shift();
        if (!spec) {
          this.finished = true;
          return finish('All planned scenarios processed.');
        }
        this.current = { spec, gen: spec.run() };
      }
      const r = this.current.gen.next();
      if (!r.done) return { ...r.value, scenarioId: r.value.scenarioId ?? this.current.spec.planItem.id } as AgentAction;
      this.current = null;
    }
    return finish('Planner guard reached.');
  }

  /* ------------------------------------------------------------------ */
  /* Planning: requirement wording -> goals                              */
  /* ------------------------------------------------------------------ */

  private buildGoals(input: PlanInput): GoalSpec[] {
    const specs: GoalSpec[] = [];
    let n = 0;
    const add = (req: Requirement | Requirement[], title: string, technique: PlanItem['technique'], risk: PlanItem['risk'], rationale: string, run: () => Goal) => {
      const reqs = Array.isArray(req) ? req : [req];
      n += 1;
      specs.push({ planItem: { id: `S${String(n).padStart(2, '0')}`, title, requirementIds: reqs.map((r) => r.id), technique, risk, rationale }, run });
    };
    const R = input.requirements;
    const txt = (r: Requirement) => r.text.toLowerCase();
    const authNeg = R.filter((r) => r.category === 'auth' && /invalid|reject|wrong|incorrect/.test(txt(r)));
    const authPos = R.filter((r) => r.category === 'auth' && !authNeg.includes(r));
    const lineReq = R.find((r) => r.category === 'cart' && /subtotal|multipl/.test(txt(r)) && !/sum of/.test(txt(r)));
    const totalReq = R.find((r) => r.category === 'cart' && /total/.test(txt(r)) && /sum/.test(txt(r)));
    const qtyReq = R.find((r) => r.category === 'cart' && /quantit/.test(txt(r)) && /\d+\s*(?:to|-|–)\s*\d+/.test(txt(r)));
    const chkRequired = R.find((r) => r.category === 'checkout' && /requir|missing/.test(txt(r)));
    const chkEmail = R.find((r) => r.category === 'checkout' && /email/.test(txt(r)) && /valid|format|reject/.test(txt(r)) && r !== chkRequired);
    const chkConfirm = R.find((r) => r.category === 'checkout' && /confirm|order total/.test(txt(r)));
    const searchNone = R.filter((r) => r.category === 'search' && /no matching|no products|no results|not found/.test(txt(r)));
    const searchPos = R.filter((r) => r.category === 'search' && !searchNone.includes(r));
    const ui = R.filter((r) => r.category === 'ui');
    const resp = R.filter((r) => r.category === 'responsive');

    for (const r of authNeg) add(r, 'Reject invalid credentials', 'authentication', 'high', 'Authentication failures can lock out or wrongly admit users.', () => this.goalLoginInvalid(r));
    if (authPos.length) {
      for (const r of authPos) add(r, 'Log in with the provided test account', 'authentication', 'high', 'Every other flow depends on a working login.', () => this.goalLoginValid(r));
    }
    if (lineReq || totalReq) {
      add([lineReq, totalReq].filter(Boolean) as Requirement[], 'Cart arithmetic with several lines and boundary quantities', 'boundary', 'high', 'Wrong totals directly affect revenue.', () => this.goalCartMath(lineReq, totalReq, qtyReq));
    }
    if (qtyReq) add(qtyReq, 'Reject out-of-range and non-numeric quantities', 'boundary', 'high', 'Boundary values just outside the allowed range are common validation gaps.', () => this.goalQuantityBounds(qtyReq));
    for (const r of ui) add(r, 'Console and network health on visited pages', 'console', 'medium', 'Script errors often break flows silently.', () => this.goalHealth(r));
    if (chkRequired) add(chkRequired, 'Checkout blocks each missing required field', 'validation', 'high', 'Missing validation creates unusable orders.', () => this.goalCheckoutRequired(chkRequired));
    if (chkEmail) add(chkEmail, 'Checkout rejects a malformed email', 'negative', 'high', 'Invalid contact data breaks order communication.', () => this.goalCheckoutEmail(chkEmail));
    if (chkConfirm) add(chkConfirm, 'Complete checkout and compare order total to cart total', 'positive', 'high', 'Order totals must match what the customer saw.', () => this.goalCheckoutSuccess(chkConfirm));
    for (const r of searchPos) {
      add(r, 'Search returns exactly the matching products', 'positive', 'medium', 'Search drives product discovery.', () => this.goalSearch(r, 'as-seen'));
      if (/case/.test(txt(r))) add(r, 'Search ignores letter case', 'edge', 'medium', 'Case handling is a frequent search edge case.', () => this.goalSearch(r, 'upper'));
    }
    for (const r of searchNone) add(r, 'Search with no matches shows an empty-state message', 'negative', 'low', 'Empty states are often untested.', () => this.goalSearchNone(r));
    if (input.checkResponsive) for (const r of resp) add(r, 'Mobile viewport has no horizontal scrolling', 'responsive', 'low', 'Mobile users are a large share of shoppers.', () => this.goalResponsive(r));
    const covered = new Set(specs.flatMap((s) => s.planItem.requirementIds));
    for (const r of R.filter((x) => !covered.has(x.id))) {
      add(r, `No deterministic strategy for ${r.id}`, 'navigation', 'low', 'Requires a model provider or a manual test.', () => this.goalUnsupported(r));
    }
    return specs;
  }

  /* ------------------------------------------------------------------ */
  /* Observation helpers                                                  */
  /* ------------------------------------------------------------------ */

  private el(pred: (e: ObservedElement) => boolean): ObservedElement | undefined {
    return this.obs.elements.find(pred);
  }
  private byName(role: RegExp, name: RegExp) {
    return this.el((e) => role.test(e.role) && name.test(e.name));
  }
  private passwordField() {
    return this.el((e) => e.inputType === 'password');
  }
  private usernameField() {
    const pw = this.passwordField();
    return this.el((e) => e.role === 'textbox' && e !== pw && e.inputType !== 'password' && /user|email|login|name/i.test(e.name));
  }
  private loginButton() {
    return this.byName(/button/, /log ?in|sign ?in/i);
  }
  private logoutControl() {
    return this.byName(/link|button/, /log ?out|sign ?out/i);
  }
  private isLoginPage() {
    return !!this.passwordField();
  }
  private searchBox() {
    return this.el((e) => (e.role === 'searchbox' || e.role === 'textbox') && /search/i.test(e.name));
  }
  private qtyField() {
    return this.el((e) => e.role === 'textbox' && /quantity|qty/i.test(e.name));
  }
  private hasCartTable() {
    return this.obs.tables.some((t) => t.headers.some((h) => /qty|quantity/i.test(h)));
  }
  private reqQuote(r: Requirement): string | undefined {
    return /["“]([^"”]{3,60})["”]/.exec(r.text)?.[1];
  }

  /* ------------------------------------------------------------------ */
  /* Reusable sub-goals that adapt to the current page                   */
  /* ------------------------------------------------------------------ */

  private *ensureLoggedIn(r: Requirement): Generator<AgentAction, boolean, void> {
    if (this.logoutControl()) return true;
    if (!this.ctx.credentialsAvailable) {
      yield skip(r.id, 'No test credentials were provided, so authenticated flows cannot run.');
      return false;
    }
    if (!this.isLoginPage()) {
      yield nav(this.ctx.targetOrigin, 'Return to the application entry point to find the login form.');
      if (!this.isLoginPage() && !this.logoutControl()) {
        yield skip(r.id, 'No login form found at the application entry point.');
        return false;
      }
      if (this.logoutControl()) return true;
    }
    const u = this.usernameField();
    const p = this.passwordField();
    const b = this.loginButton();
    if (!u || !p || !b) {
      yield skip(r.id, 'Login form fields could not be identified.');
      return false;
    }
    yield fill(u, CREDENTIAL_PLACEHOLDERS.username, 'Enter the provided test username.');
    yield fill(p, CREDENTIAL_PLACEHOLDERS.password, 'Enter the provided test password.');
    yield click(this.loginButton()!, 'Submit the login form.');
    if (this.obs.alerts.length > 0 || this.isLoginPage()) {
      yield skip(r.id, `Login with the provided account failed: ${this.obs.alerts[0] ?? 'still on login page'}`);
      return false;
    }
    return true;
  }

  private *ensureCatalog(r: Requirement): Generator<AgentAction, boolean, void> {
    if (!(yield* this.ensureLoggedIn(r))) return false;
    const onUnfiltered = () => this.obs.listItems.length > 0 && !/[?&]q=./.test(this.obs.url);
    if (onUnfiltered()) return true;
    const link = this.byName(/link/, /catalog|products|shop|home|inventory/i);
    if (link) yield click(link, 'Open the product listing from the main navigation.');
    else yield nav(this.ctx.targetOrigin, 'Open the application root to reach the listing.');
    if (onUnfiltered()) return true;
    yield skip(r.id, 'Could not reach an unfiltered product listing.');
    return false;
  }

  private *ensureCart(r: Requirement, minLines: number): Generator<AgentAction, boolean, void> {
    if (!(yield* this.ensureLoggedIn(r))) return false;
    const openCart = function* (this: DeterministicProvider): Generator<AgentAction, void, void> {
      const link = this.byName(/link/, /cart|basket|bag/i);
      if (link) yield click(link, 'Open the cart from the navigation.');
    }.bind(this);
    if (!this.hasCartTable()) yield* openCart();
    let lines = this.cartLines();
    let attempts = 0;
    while (lines < minLines && attempts < minLines + 2) {
      attempts += 1;
      if (!(yield* this.ensureCatalog(r))) return false;
      // Pick a product that is not already in the cart, from what the listing shows.
      const adds = this.obs.elements.filter((e) => e.role === 'button' && /add/i.test(e.name));
      const target = adds[(lines + attempts - 1) % Math.max(adds.length, 1)];
      if (!target) {
        yield skip(r.id, 'No "add to cart" control visible on the listing.');
        return false;
      }
      yield click(target, `Add a product to reach ${minLines} cart line(s).`);
      yield* openCart();
      lines = this.cartLines();
    }
    if (lines < minLines) {
      yield skip(r.id, `Cart has ${lines} line(s); ${minLines} needed.`);
      return false;
    }
    return true;
  }

  private cartLines(): number {
    const t = this.obs.tables.find((x) => x.headers.some((h) => /qty|quantity/i.test(h)));
    return t ? t.rows.length : 0;
  }

  private *setFirstQuantity(value: string, why: string): Generator<AgentAction, boolean, void> {
    const q = this.qtyField();
    if (!q) return false;
    yield fill(q, value, why);
    const btn = this.byName(/button/, /update/i);
    if (btn) yield click(btn, 'Apply the quantity change.');
    else yield press('Enter', 'Submit the quantity change.');
    return true;
  }

  private checkoutFields(): ObservedElement[] {
    return this.obs.elements.filter((e) => e.role === 'textbox' && !/search|quantity|qty/i.test(e.name));
  }

  private *ensureCheckoutForm(r: Requirement): Generator<AgentAction, boolean, void> {
    if (this.checkoutFields().length >= 2 && this.byName(/button/, /order|checkout|continue|submit|pay/i)) return true;
    if (!(yield* this.ensureCart(r, 1))) return false;
    const link = this.byName(/link|button/, /checkout/i);
    if (!link) {
      yield skip(r.id, 'No checkout entry point visible from the cart.');
      return false;
    }
    yield click(link, 'Proceed from the cart to checkout.');
    if (this.checkoutFields().length < 2) {
      yield skip(r.id, 'Checkout form not found.');
      return false;
    }
    return true;
  }

  /** Fill checkout fields so that each matches `desired`, skipping fields already correct. */
  private *fillForm(desired: (e: ObservedElement) => string, why: string): Generator<AgentAction, void, void> {
    const names = this.checkoutFields().map((f) => f.name);
    for (const name of names) {
      const field = this.checkoutFields().find((f) => f.name === name);
      if (!field) continue;
      const want = desired(field);
      if ((field.value ?? '') === want) continue;
      yield fill(field, want, `${why} (${field.name || 'field'})`);
    }
  }

  private submitButton() {
    return this.byName(/button/, /place order|order|continue|submit|checkout|pay/i);
  }

  /* ------------------------------------------------------------------ */
  /* Goals                                                                */
  /* ------------------------------------------------------------------ */

  private *goalLoginInvalid(r: Requirement): Goal {
    if (this.logoutControl()) yield click(this.logoutControl()!, 'Log out to test the login form.');
    if (!this.isLoginPage()) yield nav(this.ctx.targetOrigin, 'Open the entry point to find the login form.');
    const u = this.usernameField();
    const p = this.passwordField();
    if (!u || !p || !this.loginButton()) return void (yield skip(r.id, 'No login form found.'));
    yield fill(u, this.ctx.credentialsAvailable ? CREDENTIAL_PLACEHOLDERS.username : 'unknown_user', 'Use a known username so only the password is wrong.');
    yield fill(this.passwordField()!, WEAK_PASSWORD, 'Use a wrong password (negative test).');
    yield click(this.loginButton()!, 'Submit invalid credentials.');
    yield check('submission_rejected', r.id, {}, 'Invalid credentials must be rejected with an error.');
    if (this.isLoginPage() === false && this.logoutControl()) {
      yield note(r.id, 'Invalid credentials appear to have produced a logged-in session.', 'Logged-in navigation visible after a wrong password.');
    }
  }

  private *goalLoginValid(r: Requirement): Goal {
    if (this.logoutControl()) {
      yield check('submission_accepted', r.id, {}, 'Already logged in; session is active.');
      return;
    }
    const ok = yield* this.ensureLoggedIn(r);
    if (!ok) return;
    yield check('submission_accepted', r.id, {}, 'Valid credentials must lead to the logged-in area without errors.');
    const quoted = this.reqQuote(r);
    if (quoted) yield check('text_visible', r.id, { text: quoted }, 'The requirement names text that must appear after login.');
    if (/catalog|product/i.test(r.text) && this.obs.listItems.length === 0) {
      yield note(r.id, 'Logged in but no product listing is visible on the landing page.', 'Requirement expects the catalog after login.');
    }
  }

  private *goalCartMath(lineReq: Requirement | undefined, totalReq: Requirement | undefined, qtyReq: Requirement | undefined): Goal {
    const anchor = (lineReq ?? totalReq)!;
    if (!(yield* this.ensureCart(anchor, 2))) return;
    const checkAll = function* (why: string): Generator<AgentAction, void, void> {
      if (lineReq) yield check('line_subtotals_consistent', lineReq.id, {}, why);
      if (totalReq) yield check('total_equals_sum', totalReq.id, {}, why);
    };
    yield* checkAll('Verify arithmetic with default quantities.');
    // Boundary-value analysis: use the documented maximum if one is stated, else a mid value.
    const range = qtyReq ? /(\d+)\s*(?:to|-|–)\s*(\d+)/.exec(qtyReq.text) : null;
    const max = range ? Number(range[2]) : 5;
    const values = [...new Set([max, Math.max(2, Math.ceil(max / 3))])];
    for (const v of values) {
      if (!(yield* this.setFirstQuantity(String(v), `Set a quantity of ${v} (boundary/typical value).`))) {
        yield skip(anchor.id, 'No editable quantity field in the cart.');
        return;
      }
      if (this.obs.alerts.length) {
        yield note(qtyReq?.id ?? anchor.id, `Valid quantity ${v} was rejected: ${this.obs.alerts[0]}`, 'An in-range quantity produced an error.');
        continue;
      }
      yield* checkAll(`Verify arithmetic after setting quantity ${v}.`);
    }
  }

  private *goalQuantityBounds(r: Requirement): Goal {
    if (!(yield* this.ensureCart(r, 1))) return;
    const range = /(\d+)\s*(?:to|-|–)\s*(\d+)/.exec(r.text);
    const min = range ? Number(range[1]) : 1;
    const max = range ? Number(range[2]) : 10;
    for (const bad of [String(min - 1), String(max + 1), 'abc']) {
      if (!this.qtyField()) {
        if (!(yield* this.ensureCart(r, 1))) return;
      }
      if (!(yield* this.setFirstQuantity(bad, `Try invalid quantity "${bad}" (just outside the allowed range or non-numeric).`))) {
        return void (yield skip(r.id, 'No editable quantity field.'));
      }
      yield check('submission_rejected', r.id, {}, `Quantity "${bad}" must be rejected with an error.`);
    }
    // Restore a valid quantity so later flows start from a sane cart.
    if (this.qtyField() && this.qtyField()!.value !== '1') yield* this.setFirstQuantity('1', 'Restore a valid quantity.');
  }

  private *goalHealth(r: Requirement): Goal {
    if (/console/i.test(r.text) || r.category === 'ui') yield check('no_console_errors', r.id, {}, 'Pages visited so far must not log console errors.');
    if (/network|request/i.test(r.text)) yield check('no_failed_requests', r.id, {}, 'Pages visited so far must not have failed requests.');
  }

  private *goalCheckoutRequired(r: Requirement): Goal {
    if (!(yield* this.ensureCheckoutForm(r))) return;
    const names = this.checkoutFields().map((f) => f.name);
    const required = names.filter((n) => n.toLowerCase().split(/\s+/).some((w) => w.length >= 4 && r.text.toLowerCase().includes(w)));
    if (required.length === 0) return void (yield skip(r.id, 'Could not match form fields to the required fields in the requirement.'));
    for (const missing of required) {
      if (this.checkoutFields().length < 2) {
        if (!(yield* this.ensureCheckoutForm(r))) return;
      }
      yield* this.fillForm((f) => (f.name === missing ? '' : validValue(f.name)), `Leave "${missing}" empty, fill the rest validly`);
      const btn = this.submitButton();
      if (!btn) return void (yield skip(r.id, 'No submit control on the checkout form.'));
      yield click(btn, `Submit with "${missing}" missing.`);
      yield check('submission_rejected', r.id, {}, `Missing "${missing}" must block the order with an error.`);
    }
  }

  private *goalCheckoutEmail(r: Requirement): Goal {
    if (!(yield* this.ensureCheckoutForm(r))) return;
    const emailField = this.checkoutFields().find((f) => /e-?mail/i.test(f.name));
    if (!emailField) return void (yield skip(r.id, 'No email field on the checkout form.'));
    yield* this.fillForm((f) => (/e-?mail/i.test(f.name) ? 'not-an-email' : validValue(f.name)), 'Malformed email, everything else valid');
    const btn = this.submitButton();
    if (!btn) return void (yield skip(r.id, 'No submit control.'));
    yield click(btn, 'Submit with a malformed email.');
    yield check('submission_rejected', r.id, {}, 'A malformed email must be rejected.');
  }

  private *goalCheckoutSuccess(r: Requirement): Goal {
    if (!(yield* this.ensureCheckoutForm(r))) return;
    yield* this.fillForm((f) => validValue(f.name), 'Fill every field with valid data');
    const btn = this.submitButton();
    if (!btn) return void (yield skip(r.id, 'No submit control.'));
    yield click(btn, 'Place the order with valid data.');
    yield check('submission_accepted', r.id, {}, 'Valid checkout data must be accepted.');
    if (/total/i.test(r.text)) yield check('order_total_matches_cart', r.id, {}, 'Order total must equal the cart total seen before checkout.');
  }

  private *goalSearch(r: Requirement, mode: 'as-seen' | 'upper'): Goal {
    if (!(yield* this.ensureCatalog(r))) return;
    const box = this.searchBox();
    if (!box) return void (yield skip(r.id, 'No search box on the listing.'));
    const term = pickSearchTerm(this.obs.listItems);
    if (!term) return void (yield skip(r.id, 'Listing has no product names to derive a search term from.'));
    const query = mode === 'upper' ? term.toUpperCase() : term;
    yield fill(box, query, mode === 'upper' ? `Search "${query}" in a different letter case than shown.` : `Search "${query}", a word shared by several listed products.`);
    const btn = this.byName(/button/, /^search$/i);
    if (btn) yield click(btn, 'Run the search.');
    else yield press('Enter', 'Run the search.');
    yield check('search_results_match', r.id, { query }, 'Results must be exactly the matching products from the full listing.');
  }

  private *goalSearchNone(r: Requirement): Goal {
    if (!(yield* this.ensureCatalog(r))) return;
    const box = this.searchBox();
    if (!box) return void (yield skip(r.id, 'No search box on the listing.'));
    const query = 'zzqx no such item';
    yield fill(box, query, 'Search for text that matches nothing.');
    const btn = this.byName(/button/, /^search$/i);
    if (btn) yield click(btn, 'Run the search.');
    else yield press('Enter', 'Run the search.');
    yield check('search_results_match', r.id, { query }, 'No products should be listed.');
    const msg = this.reqQuote(r);
    if (msg) yield check('text_visible', r.id, { text: msg }, 'The documented empty-state message must be shown.');
  }

  private *goalResponsive(r: Requirement): Goal {
    const width = Number(/(\d{3,4})\s*(?:pixel|px)/i.exec(r.text)?.[1] ?? 375);
    yield { type: 'set_viewport', width, height: 812, rationale: `Switch to a ${width}px mobile viewport.` };
    yield check('no_horizontal_overflow', r.id, {}, 'Current page must fit the mobile width.');
    const link = this.byName(/link/, /cart/i);
    if (link) {
      yield click(link, 'Check a second page at the mobile width.');
      yield check('no_horizontal_overflow', r.id, {}, 'Second page must fit the mobile width.');
    }
    yield { type: 'set_viewport', width: 1280, height: 800, rationale: 'Restore the desktop viewport.' };
  }

  private *goalUnsupported(r: Requirement): Goal {
    yield skip(r.id, 'The deterministic harness has no strategy for this requirement; it needs a model provider or a manual test.');
  }
}

/* ---------------------------------------------------------------------- */

function finish(summary: string): AgentAction {
  return { type: 'finish', summary, rationale: 'Plan exhausted.' };
}
function nav(url: string, rationale: string): AgentAction {
  return { type: 'navigate', url, rationale };
}
function click(e: ObservedElement, rationale: string): AgentAction {
  return { type: 'click', ref: e.ref, rationale };
}
function fill(e: ObservedElement, value: string, rationale: string): AgentAction {
  return { type: 'fill', ref: e.ref, value, rationale };
}
function press(key: 'Enter' | 'Tab' | 'Escape', rationale: string): AgentAction {
  return { type: 'press', key, rationale };
}
function check(checkType: CheckType, requirementId: string, params: { query?: string; text?: string }, rationale: string): AgentAction {
  return { type: 'check', checkType, requirementId, params, rationale };
}
function note(requirementId: string, summary: string, rationale: string): AgentAction {
  return { type: 'note', requirementId, summary, rationale };
}
function skip(requirementId: string, reason: string): AgentAction {
  return { type: 'skip', requirementId, reason, rationale: reason };
}

export function validValue(label: string): string {
  const l = label.toLowerCase();
  if (/e-?mail/.test(l)) return 'qa.tester@example.com';
  if (/postal|zip|post code/.test(l)) return '12345';
  if (/phone|tel/.test(l)) return '5550100';
  if (/address|street/.test(l)) return '1 Test Street';
  if (/first/.test(l)) return 'Ada';
  if (/last/.test(l)) return 'Tester';
  if (/name/.test(l)) return 'Ada Tester';
  if (/city/.test(l)) return 'Testville';
  return 'Test value';
}

/**
 * Choose a search term from what the listing actually shows: prefer a word
 * shared by several product names (so the expected result set has >1 item),
 * otherwise the first word of the first product.
 */
export function pickSearchTerm(names: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const n of names) {
    for (const w of new Set(n.split(/[^A-Za-z]+/).filter((x) => x.length >= 3))) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  const shared = [...counts.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (shared[0]) return shared[0][0];
  return names[0]?.split(/\s+/)[0];
}
