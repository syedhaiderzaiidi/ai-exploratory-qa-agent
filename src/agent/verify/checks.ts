import type { Criterion, FailureKind, PageKind } from '../../shared/hybrid.ts';
import type { CheckType, ObservedElement } from '../../shared/schemas.ts';
import { evaluateCheck, parseMoney } from '../validator.ts';
import { Blocked, type Driver, type Observed, type Shot } from './driver.ts';

/**
 * Independently defined checks. They are built from the acceptance criteria
 * alone, never from what the AI did, and each asserts a change of state, a value
 * or a refusal: that a control is visible establishes nothing.
 *
 * The catalogue covers common web behaviour (sign-in, health, layout) and shop
 * behaviour. A criterion without a check here is reported as not verified.
 */

export interface Check {
  /** `feature` or `feature:variant|case|path`; stable enough to automate a regression test. */
  id: string;
  criterion: Criterion;
  /** Extra requirement wording that changes what is asserted. */
  requirement: string;
  run: (d: Driver) => Promise<Observed[]>;
}

const WRONG_PASSWORD = 'not-the-right-password-1';
const MOBILE = { width: 375, height: 812 };

/* ---------- helpers ---------- */

function result(d: Driver, expected: string, problems: string[], ok: string, extra: Partial<Observed> & { failure?: FailureKind } = {}): Observed {
  const failed = problems.length > 0;
  return {
    path: d.page,
    outcome: failed ? 'fail' : 'pass',
    items: [],
    failedItems: [],
    expected,
    actual: failed ? problems.join('; ') : ok,
    steps: [...d.steps, `Verify: ${expected}`],
    shots: failed && d.lastShot ? [d.lastShot] : [],
    ...extra,
    failure: failed ? extra.failure : undefined,
  };
}

/** Run one of the run loop's oracles on the current page, so both sources are judged alike. */
function oracle(d: Driver, checkType: CheckType, failure: FailureKind, params: { text?: string; query?: string } = {}): Observed {
  const r = evaluateCheck({ type: 'check', checkType, requirementId: 'verify', params, rationale: 'verification' }, d.obs, d.memory, 0);
  if (r.status === 'error') throw new Blocked(r.actual);
  return result(d, r.expected, r.status === 'fail' ? [r.actual] : [], r.actual, { failure });
}

/** Add the first `count` items that have a working add control. */
async function addSome(d: Driver, count: number): Promise<string[]> {
  const added: string[] = [];
  const silent: string[] = [];
  for (const item of d.items()) {
    const changed = await d.addItem(item);
    if (changed === undefined) continue;
    (changed ? added : silent).push(item);
    if (added.length + silent.length === count) break;
  }
  // An add that shows nothing may still have worked: the cart decides.
  if (silent.length) {
    await d.toCart();
    const inCart = d.lineNames();
    added.push(...silent.filter((i) => inCart.includes(i)));
    await d.toListing();
  }
  if (added.length === 0) throw new Blocked('No item could be added to the cart');
  return added;
}

async function toCheckout(d: Driver): Promise<string[]> {
  await d.signIn();
  const added = await addSome(d, 2);
  await d.toCart();
  await d.click(d.need(/check ?out/i, 'checkout control'));
  return added;
}

const CHECKOUT_FIELDS: Array<{ name: RegExp; word: RegExp; value: string }> = [
  { name: /first ?name/i, word: /first name/, value: 'Test' },
  { name: /last ?name|surname/i, word: /last name/, value: 'Customer' },
  { name: /full ?name|^name$/i, word: /full name|^name$/, value: 'Test Customer' },
  { name: /e-?mail/i, word: /e-?mail/, value: 'test@example.com' },
  { name: /address|street/i, word: /address/, value: '1 Test Street' },
  { name: /^(city|town)\b/i, word: /city|town/, value: 'Valencia' },
  { name: /postal|zip|post ?code/i, word: /postal|zip|post ?code/, value: '12345' },
  { name: /phone|mobile/i, word: /phone/, value: '612345678' },
];

/** Whether the page just opened is really the page of this item. */
const showsItem = (d: Driver, item: string) => d.obs.headings.includes(item) || d.obs.listItems.includes(item);

const formFields = (d: Driver) => d.obs.elements.filter((e) => e.role === 'textbox' && e.inputType !== 'password');
const fieldSpec = (e: ObservedElement) => CHECKOUT_FIELDS.find((f) => f.name.test(e.name));
const submitButton = (d: Driver) => d.need(/^(continue|place order|submit|next|review order)\b/i, 'submit button', /button/);

/** Fill every recognised field except `skip`; returns what was typed, by field name. */
async function fillForm(d: Driver, opts: { skip?: RegExp; override?: { word: RegExp; value: string } } = {}): Promise<Map<string, string>> {
  const typed = new Map<string, string>();
  const names = formFields(d).map((e) => e.name);
  if (names.length === 0) throw new Blocked('No checkout form was found');
  for (const name of names) {
    const el = d.find(new RegExp(`^${escapeRegExp(name)}$`), /textbox/);
    const spec = el && fieldSpec(el);
    if (!el || !spec) continue;
    const value = opts.skip?.test(name) ? '' : opts.override?.word.test(name) ? opts.override.value : spec.value;
    await d.fill(el, value);
    typed.set(name, value);
  }
  return typed;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const data = (typed: Map<string, string>) => [...typed].map(([k, v]) => `${k}="${v}"`).join(', ');

/** Complete, valid details, submitted. Reports fields that did not keep what was typed. */
async function submitValid(d: Driver) {
  const added = await toCheckout(d);
  const typed = await fillForm(d);
  const wrong = [...typed].flatMap(([name, value]) => {
    const shown = d.obs.elements.find((e) => e.name === name)?.value ?? '';
    return shown === value ? [] : [`"${name}" holds "${shown}" after "${value}" was typed`];
  });
  const formUrl = d.obs.url;
  await d.click(submitButton(d));
  // Only checkout fields count: a footer subscription box is on every page.
  const stayed = d.obs.url === formUrl && formFields(d).some((e) => fieldSpec(e));
  const refused = d.obs.alerts.length ? [`Error shown: ${d.obs.alerts.join(' | ').slice(0, 200)}`] : stayed ? ['The form was not accepted'] : [];
  return { added, typed, problems: refused.length ? [...refused, ...wrong] : [] };
}

/** Visit sign-in, listing, cart and checkout the way a shopper would, without reloading. */
async function walk(d: Driver, visit: (path: PageKind) => void | Promise<void>) {
  await visit(d.page);
  await d.signIn();
  await visit(d.page);
  const item = d.obs.listItems[0];
  if (item) await d.addItem(item);
  const cart = d.find(/^cart\b|shopping[ -]?cart|^basket\b/i);
  if (!cart) return;
  await d.click(cart);
  await visit(d.page);
  const checkout = d.find(/check ?out/i);
  if (!checkout) return;
  await d.click(checkout);
  await visit(d.page);
}

/* ---------- catalogue ---------- */

type Body = (d: Driver) => Promise<Observed | Observed[]>;

export function planChecks(criteria: Criterion[], requirementText: (id: string) => string): Check[] {
  const checks: Check[] = [];
  for (const criterion of criteria) {
    const requirement = requirementText(criterion.requirementId);
    const add = (dimension: string | undefined, body: Body) =>
      checks.push({
        id: dimension ? `${criterion.feature}:${dimension}` : criterion.feature,
        criterion,
        requirement,
        run: async (d) => [await body(d)].flat(),
      });
    build(criterion, requirement, add);
  }
  return checks;
}

function build(criterion: Criterion, requirement: string, add: (dimension: string | undefined, body: Body) => void) {
  switch (criterion.feature) {
    case 'auth.valid-login':
      return add(undefined, async (d) => {
        if (!d.ctx.credentials) throw new Blocked('No test account was provided');
        const before = d.obs.url;
        await d.submitLogin('{{username}}', '{{password}}');
        const problems = d.passwordField() || d.obs.url === before ? [`Still on the sign-in form: ${d.obs.alerts.join(' | ') || 'no message'}`] : [];
        return result(d, 'Signing in with a valid account opens the signed-in page', problems, `The page at ${new URL(d.obs.url).pathname} opened`, { path: 'login', failure: 'rejected-valid' });
      });

    case 'auth.rejects-invalid':
      for (const testCase of criterion.cases) {
        add(testCase, async (d) => {
          const username = testCase === 'missing username' ? '' : d.ctx.credentials ? '{{username}}' : 'nobody';
          const password = testCase === 'missing password' ? '' : WRONG_PASSWORD;
          await d.submitLogin(username, password);
          const problems = !d.passwordField() ? ['The sign-in was accepted'] : d.obs.alerts.length === 0 ? ['No error message was shown'] : [];
          return result(d, `Signing in with a ${testCase} is refused with a message`, problems, `Refused: ${d.obs.alerts.join(' | ')}`, { path: 'login', testCase, failure: 'accepted-invalid' });
        });
      }
      return;

    case 'auth.logout-protection':
      return add(undefined, async (d) => {
        await d.signIn();
        const protectedUrl = d.home;
        let out = d.find(/log ?out|sign ?out/i);
        if (!out) {
          await d.click(d.need(/menu/i, 'menu or sign-out control'));
          out = d.need(/log ?out|sign ?out/i, 'sign-out control');
        }
        await d.click(out);
        await d.goto(protectedUrl);
        const problems = !d.passwordField() || d.obs.listItems.length > 0 ? ['The protected page still opens after signing out'] : [];
        return result(d, 'After signing out, the protected page asks for a sign-in', problems, 'The sign-in form was shown', { path: 'login', failure: 'wrong-state' });
      });

    case 'listing.completeness':
      return add(undefined, async (d) => {
        await d.signIn();
        const items = d.items();
        // An add control is expected on the list only if it is asked for, or other items have one.
        const needsAdd = /\badd\b/i.test(requirement) || items.some((i) => d.itemControl('add', i));
        const bad = items.filter((item, i) => (needsAdd && !d.itemControl('add', item)) || (d.obs.listPrices !== undefined && parseMoney(d.obs.listPrices[i] ?? '') === null));
        const what = needsAdd ? 'price or add control' : 'price';
        return result(d, `Every listed item shows its name${needsAdd ? ', a price and an add control' : ' and a price'}`, bad.map((i) => `${i}: ${what} missing`), `${items.length} items complete`, {
          items,
          failedItems: bad,
          failure: 'content-mismatch',
        });
      });

    case 'listing.sort': {
      const options: Record<string, RegExp> = {
        name_asc: /a to z|a-z/i,
        name_desc: /z to a|z-a/i,
        price_asc: /low to high/i,
        price_desc: /high to low/i,
      };
      for (const variant of criterion.variants) {
        add(variant, async (d) => {
          await d.signIn();
          const list = d.obs.elements.find((e) => e.role === 'combobox' && e.options?.some((o) => options[variant]!.test(o)));
          if (!list) throw new Blocked(`No sort option for ${variant} was found`);
          const value = list.options!.find((o) => options[variant]!.test(o))!.split(': ')[0]!;
          await d.fill(list, value);
          return { ...oracle(d, 'list_order', 'wrong-order', { text: variant }), variant };
        });
      }
      return;
    }

    case 'detail.consistency':
      return add(undefined, async (d) => {
        await d.signIn();
        const items = d.items();
        const prices = d.obs.listPrices;
        if (!prices) throw new Blocked('Prices on the list could not be read');
        const pictures = new Map((await d.session.itemImages()).map((i) => [i.name, i.src]));
        const problems: string[] = [];
        const bad: string[] = [];
        let shot: Shot | undefined;
        let path: PageKind = 'detail';
        for (const [i, item] of items.entries()) {
          const open = d.itemControl('view', item) ?? d.obs.elements.find((e) => e.name === item && /link|button/.test(e.role));
          if (!open) throw new Blocked(`No way to open "${item}" was found`);
          await d.click(open);
          path = d.page;
          const text = `${d.obs.headings.join(' ')} ${d.obs.textExcerpt}`;
          const picture = (await d.session.itemImages()).find((x) => x.name === item)?.src;
          const wrong = [
            !showsItem(d, item) && `the name "${item}" is not shown`,
            !text.includes(prices[i]!) && `the price ${prices[i]} is not shown`,
            picture && pictures.has(item) && picture !== pictures.get(item) && 'a different picture is shown',
          ].filter(Boolean);
          if (wrong.length) {
            bad.push(item);
            problems.push(`${item}: ${wrong.join(', ')}`);
            shot ??= d.lastShot;
          }
          await d.toListing();
        }
        return result(d, 'Opening each item shows the same name, price and picture as the list', problems, `${items.length} items match`, {
          path,
          items,
          failedItems: bad,
          shots: shot ? [shot] : [],
          failure: 'content-mismatch',
        });
      });

    case 'cart.add': {
      /** Click add for each item (from the list or its own page), then confirm identity in the cart. */
      const check = (path: 'listing' | 'detail') => async (d: Driver) => {
        await d.signIn();
        const items = d.items().slice(0, path === 'detail' ? 3 : 20);
        const clicked: string[] = [];
        const dead: string[] = [];
        let shot: Shot | undefined;
        let wrongPage = 0;
        for (const item of items) {
          if (path === 'detail') {
            const open = d.itemControl('view', item) ?? d.obs.elements.find((e) => e.name === item && /link|button/.test(e.role));
            if (!open) throw new Blocked('Items have no page of their own');
            await d.click(open);
            // On another item's page, adding says nothing about this one: that fault belongs to the detail check.
            if (!showsItem(d, item)) {
              wrongPage += 1;
              await d.toListing();
              continue;
            }
          }
          const el = d.itemControl('add', item) ?? (path === 'detail' ? d.find(/^add to (cart|basket|bag)/i) : undefined);
          if (el) {
            clicked.push(item);
            if (!(await d.click(el))) {
              dead.push(item);
              shot ??= d.lastShot;
            }
          }
          if (path === 'detail') await d.toListing();
        }
        if (clicked.length === 0) {
          throw new Blocked(wrongPage ? 'Opening an item shows a different item, so adding from its page cannot be judged' : `No add control was found on the ${path} page`);
        }
        await d.toCart();
        const inCart = d.lineNames();
        // A click that showed nothing but did put the item in the cart still worked.
        for (let i = dead.length - 1; i >= 0; i--) if (inCart.includes(dead[i]!)) dead.splice(i, 1);
        const missing = clicked.filter((i) => !dead.includes(i) && !inCart.includes(i));
        if (missing.length) shot ??= d.lastShot;
        const problems = [
          ...(dead.length ? [`Adding does nothing for: ${dead.join(', ')}`] : []),
          ...(missing.length ? [`Not in the cart afterwards: ${missing.join(', ')}; the cart holds ${inCart.join(', ') || 'nothing'}`] : []),
        ];
        return result(d, `Adding from the ${path} page puts exactly that item in the cart`, problems, `${clicked.length} item(s) added and listed in the cart`, {
          path,
          items: clicked,
          failedItems: [...dead, ...missing],
          shots: shot ? [shot] : [],
          failure: dead.length ? 'no-effect' : 'wrong-state',
        });
      };
      add('listing', check('listing'));
      add('detail', check('detail'));
      return;
    }

    case 'cart.remove': {
      add('listing', async (d) => {
        await d.signIn();
        const tried: string[] = [];
        const dead: string[] = [];
        let shot: Shot | undefined;
        for (const item of d.items()) {
          const addEl = d.itemControl('add', item);
          // Removal can only be judged for an item that was actually added.
          if (!addEl || !(await d.click(addEl))) continue;
          const remove = d.itemControl('remove', item);
          if (!remove) continue;
          tried.push(item);
          if (!(await d.click(remove))) {
            dead.push(item);
            shot ??= d.lastShot;
          }
        }
        // No remove control on the list is not a failure: this path does not exist here.
        if (tried.length === 0) throw new Blocked('NOT_OFFERED');
        await d.toCart();
        const still = tried.filter((i) => d.lineNames().includes(i));
        if (still.length) shot ??= d.lastShot;
        const bad = [...new Set([...dead, ...still])];
        const problems = bad.length ? [`Remove does not take these out of the cart: ${bad.join(', ')}`] : [];
        return result(d, 'Remove on the list takes that item out of the cart', problems, `${tried.length} item(s) removed`, {
          path: 'listing',
          items: tried,
          failedItems: bad,
          shots: shot ? [shot] : [],
          failure: dead.length ? 'no-effect' : 'wrong-state',
        });
      });
      add('cart', async (d) => {
        await d.signIn();
        const added = await addSome(d, 3);
        await d.toCart();
        const present = d.lineNames();
        const targets = added.filter((i) => present.includes(i));
        if (targets.length === 0) throw new Blocked('None of the added items appear in the cart');
        const bad: string[] = [];
        let shot: Shot | undefined;
        for (const item of targets) {
          const before = d.lineNames();
          await d.click(d.itemControl('remove', item) ?? d.need(new RegExp(`remove.*${escapeRegExp(item)}`, 'i'), `remove control for ${item}`));
          const after = d.lineNames();
          if (after.includes(item) || before.some((other) => other !== item && !after.includes(other))) {
            bad.push(item);
            shot ??= d.lastShot;
          }
        }
        const problems = bad.length ? [`Removing in the cart did not remove exactly: ${bad.join(', ')}`] : [];
        return result(d, 'Remove in the cart takes out that item and no other', problems, `${targets.length} item(s) removed one at a time`, {
          path: 'cart',
          items: targets,
          failedItems: bad,
          shots: shot ? [shot] : [],
          failure: 'wrong-state',
        });
      });
      return;
    }

    case 'cart.persistence':
      return add(undefined, async (d) => {
        await d.signIn();
        const added = await addSome(d, 2);
        await d.toCart();
        const first = d.lineNames();
        const cartUrl = d.obs.url;
        await d.toListing();
        await d.toCart();
        const afterNavigation = d.lineNames();
        await d.goto(cartUrl);
        const afterReload = d.lineNames();
        const lost = added.filter((i) => !first.includes(i) || !afterNavigation.includes(i) || !afterReload.includes(i));
        return result(d, 'The cart holds the same items after moving around and reloading', lost.length ? [`Missing from the cart: ${lost.join(', ')}`] : [], `Still holds ${added.join(', ')}`, {
          path: 'cart',
          items: added,
          failedItems: lost,
          failure: 'wrong-state',
        });
      });

    case 'cart.line-subtotal':
    case 'cart.total':
      return add(undefined, async (d) => {
        await d.signIn();
        await addSome(d, 3);
        await d.toCart();
        // A quantity above one is where line arithmetic goes wrong.
        const quantity = d.find(/quantity/i, /textbox/);
        const update = d.find(/update/i, /button/);
        let doubled = false;
        if (quantity && update) {
          await d.fill(quantity, '3');
          await d.click(d.need(/update/i, 'update control', /button/));
        } else if (!quantity) {
          // No quantity field: add the first item a second time instead.
          const first = d.lineNames()[0];
          if (first) {
            await d.toListing();
            doubled = (await d.addItem(first)) !== undefined;
            await d.toCart();
          }
        }
        const testData = quantity && update ? 'one line with quantity 3' : doubled ? 'one item added twice' : 'quantity 1 per line';
        return { ...oracle(d, criterion.feature === 'cart.total' ? 'total_equals_sum' : 'line_subtotals_consistent', 'wrong-value'), testData };
      });

    case 'cart.quantity-bounds': {
      const values: Record<string, string> = { 'below minimum': '0', 'above maximum': '11', 'not a whole number': '2.5', minimum: '1', maximum: '10' };
      for (const testCase of criterion.cases) {
        add(testCase, async (d) => {
          await d.signIn();
          await addSome(d, 1);
          await d.toCart();
          const value = values[testCase]!;
          await d.fill(d.need(/quantity/i, 'quantity field', /textbox/), value);
          await d.click(d.need(/update/i, 'update control', /button/));
          const valid = testCase === 'minimum' || testCase === 'maximum';
          const refused = d.obs.alerts.length > 0;
          const problems = valid === refused ? [valid ? `Quantity ${value} was refused: ${d.obs.alerts.join(' | ')}` : `Quantity ${value} was accepted`] : [];
          return result(d, `A quantity of ${value} is ${valid ? 'accepted' : 'refused with a message'}`, problems, valid ? 'Accepted' : `Refused: ${d.obs.alerts.join(' | ')}`, {
            testCase,
            testData: `quantity="${value}"`,
            failure: valid ? 'rejected-valid' : 'accepted-invalid',
          });
        });
      }
      return;
    }

    case 'checkout.required-fields':
      for (const testCase of criterion.cases) {
        add(testCase, async (d) => {
          await toCheckout(d);
          const field = formFields(d).find((e) => fieldSpec(e)?.word.test(testCase));
          if (!field) throw new Blocked(`No field for "${testCase}" was found`);
          const typed = await fillForm(d, { skip: new RegExp(`^${escapeRegExp(field.name)}$`) });
          await d.click(submitButton(d));
          const problems = d.obs.alerts.length === 0 ? [`Submitted without a ${testCase} and no error was shown`] : [];
          return result(d, `Submitting without a ${testCase} is refused with a message`, problems, `Refused: ${d.obs.alerts.join(' | ')}`, {
            path: 'checkout',
            testCase,
            testData: data(typed),
            failure: 'accepted-invalid',
          });
        });
      }
      return;

    case 'checkout.email-format':
      return add(undefined, async (d) => {
        await toCheckout(d);
        const typed = await fillForm(d, { override: { word: /e-?mail/i, value: 'not-an-email' } });
        await d.click(submitButton(d));
        const problems = d.obs.alerts.length === 0 ? ['A malformed email address was accepted'] : [];
        return result(d, 'A malformed email address is refused with a message', problems, `Refused: ${d.obs.alerts.join(' | ')}`, { path: 'checkout', testData: data(typed), failure: 'accepted-invalid' });
      });

    case 'checkout.accepts-valid':
      return add(undefined, async (d) => {
        const { typed, problems } = await submitValid(d);
        return result(d, 'Complete, valid details are accepted and the next step opens', problems, `Accepted; "${d.obs.headings[0] ?? d.obs.title}" opened`, {
          path: 'checkout',
          testData: data(typed),
          failure: 'rejected-valid',
        });
      });

    case 'checkout.totals':
      return add(undefined, async (d) => {
        const { added, problems } = await submitValid(d);
        if (problems.length) throw new Blocked(`The order summary could not be reached: ${problems[0]}`);
        const names = d.lineNames();
        const totals = oracle(d, 'total_equals_sum', 'wrong-value');
        const missing = added.filter((i) => !names.includes(i));
        return missing.length ? { ...totals, outcome: 'fail', failure: 'wrong-value', actual: `Summary lacks ${missing.join(', ')}; ${totals.actual}`, items: added, failedItems: missing } : { ...totals, items: added };
      });

    case 'order.confirmation':
    case 'order.total':
      return add(undefined, async (d) => {
        const { added, typed, problems } = await submitValid(d);
        if (problems.length) throw new Blocked(`The order could not be submitted: ${problems[0]}`);
        const finish = d.find(/^(finish|place order|confirm order)\b/i, /button/);
        if (finish) await d.click(finish);
        if (criterion.feature === 'order.total') return { ...oracle(d, 'order_total_matches_cart', 'wrong-value'), testData: data(typed) };
        const text = `${d.obs.headings.join(' ')} ${d.obs.textExcerpt}`;
        const confirmed = /thank you|order (confirmed|complete|placed|received)|checkout: complete/i.test(text);
        const confirmation = d.lastShot;
        let left: string[] = [];
        // Downstream state: a confirmation with the items still in the cart is not a completed order.
        if (confirmed && d.find(/^cart\b|shopping[ -]?cart|^basket\b/i)) {
          await d.toCart();
          left = added.filter((i) => d.lineNames().includes(i));
        }
        const issues = !confirmed ? ['No order confirmation was shown'] : left.length ? [`Confirmed, but still in the cart: ${left.join(', ')}`] : [];
        return result(d, 'Finishing shows a confirmation and empties the cart', issues, 'Confirmation shown and the cart is empty', {
          path: 'confirmation',
          items: added,
          failedItems: left,
          shots: issues.length && confirmation ? [confirmation] : [],
          testData: data(typed),
          failure: 'wrong-state',
        });
      });

    case 'search.match':
    case 'search.empty':
      return add(undefined, async (d) => {
        await d.signIn();
        const items = d.items();
        const box = d.need(/search/i, 'search field', /textbox|searchbox/);
        const query = criterion.feature === 'search.empty' ? 'zzz-no-such-item' : items[0]!.split(' ').at(-1)!.toUpperCase();
        await d.fill(box, query);
        const go = d.find(/^search$/i, /button/);
        if (go) await d.click(go);
        else await d.press('Enter');
        if (criterion.feature === 'search.match') return { ...oracle(d, 'search_results_match', 'content-mismatch', { query }), testData: `query="${query}"` };
        const said = /no (products|results|items|matches)|not found|nothing/i.test(d.obs.textExcerpt);
        const issues = d.obs.listItems.length > 0 ? ['Items are still listed'] : said ? [] : ['No message says that nothing matched'];
        return result(d, 'A search without matches says that nothing was found', issues, 'An empty-state message was shown', { testData: `query="${query}"`, failure: 'content-mismatch' });
      });

    case 'health.console':
      return add(undefined, async (d) => {
        await walk(d, () => {});
        const network = /network request|failed request/i.test(requirement) ? d.session.allNetworkFailures : [];
        const problems = [...new Set([...d.session.allConsoleErrors, ...network])].slice(0, 5);
        return result(d, 'No errors while visiting the main pages', problems.length ? [problems.join(' | ')] : [], 'None recorded', { path: 'other', shots: [], failure: 'console-error' });
      });

    case 'layout.responsive':
      return add(undefined, async (d) => {
        await d.viewport(MOBILE.width, MOBILE.height);
        const seen: Observed[] = [];
        await walk(d, async (path) => {
          const overflow = d.obs.horizontalOverflowPx;
          const picture = overflow > 1 ? await d.session.capture() : undefined;
          seen.push(
            result(d, `No horizontal scrolling at ${MOBILE.width}px on the ${path} page`, overflow > 1 ? [`Content overflows by ${overflow}px`] : [], 'Content fits the viewport', {
              path,
              shots: picture ? [{ caption: `Horizontal overflow at ${MOBILE.width}px on ${path}`, after: picture }] : [],
              failure: 'layout-overflow',
            }),
          );
        });
        return seen;
      });

    case 'listing.images':
      return add(undefined, async (d) => {
        await d.signIn();
        const images = await d.session.itemImages();
        if (images.length < 3) throw new Blocked('NOT_OFFERED');
        const shared = images.filter((i) => images.some((o) => o.src === i.src && o.name !== i.name)).map((i) => i.name);
        const picture = await d.session.capture();
        return result(d, 'Different items show different pictures', shared.length ? [`One picture is used for: ${shared.join(', ')}`] : [], `${images.length} distinct pictures`, {
          items: images.map((i) => i.name),
          failedItems: shared,
          shots: shared.length ? [{ caption: 'The item list', after: picture }] : [],
          failure: 'content-mismatch',
        });
      });

    case 'other':
      return;
  }
}
