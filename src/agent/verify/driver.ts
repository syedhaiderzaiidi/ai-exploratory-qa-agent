import path from 'node:path';
import type { FailureKind, PageKind } from '../../shared/hybrid.ts';
import type { Account, AgentAction, Observation, ObservedElement } from '../../shared/schemas.ts';
import type { ApplicationAdapter } from '../adapters/index.ts';
import { BrowserSession } from '../executor.ts';
import { controlItem, pageKind } from '../hybrid/criteria.ts';
import { reviewAction, type TargetPolicy } from '../policy.ts';
import type { Redactor } from '../redact.ts';
import { readableStep } from '../repro.ts';
import { newMemory, remember, visibleState, type ValidationMemory } from '../validator.ts';

/**
 * What a deterministic check drives the application with: one fresh browser
 * session, the same safety policy as the agent, and a written record of steps.
 */

export interface VerifyContext {
  targetUrl: string;
  credentials?: { username: string; password: string };
  account: Account;
  adapter?: ApplicationAdapter;
  policy: TargetPolicy;
  redactor: Redactor;
  artifactsDir: string;
  headless: boolean;
  executablePath?: string;
  isSandbox: boolean;
  signal: AbortSignal;
}

export interface Shot {
  caption: string;
  before?: Buffer;
  after?: Buffer;
}

export interface Observed {
  path: PageKind;
  outcome: 'pass' | 'fail' | 'blocked' | 'inconclusive';
  items: string[];
  failedItems: string[];
  expected: string;
  actual: string;
  testData?: string;
  failure?: FailureKind;
  variant?: string;
  testCase?: string;
  steps: string[];
  shots: Shot[];
}

/** The check cannot be carried out here. Never a pass and never a product failure. */
export class Blocked extends Error {
  override name = 'Blocked';
}

export class Driver {
  readonly ctx: VerifyContext;
  readonly session: BrowserSession;
  readonly memory: ValidationMemory = newMemory();
  readonly steps: string[] = [];
  obs!: Observation;
  home = '';
  lastShot: Shot | undefined;

  private constructor(ctx: VerifyContext, session: BrowserSession) {
    this.ctx = ctx;
    this.session = session;
  }

  static async open(ctx: VerifyContext): Promise<Driver> {
    const session = await BrowserSession.launch({
      adapter: ctx.adapter,
      policy: ctx.policy,
      redactor: ctx.redactor,
      credentials: ctx.credentials,
      artifactsDir: path.join(ctx.artifactsDir, 'verify'),
      headless: ctx.headless,
      executablePath: ctx.executablePath,
    });
    const d = new Driver(ctx, session);
    try {
      const opened = await session.execute({ type: 'navigate', url: ctx.targetUrl, rationale: 'Open target' });
      if (!opened.ok) throw new Blocked(`Could not open the target: ${opened.message}`);
      d.steps.push(`Open ${ctx.targetUrl}`);
      await d.refresh();
    } catch (err) {
      await session.close();
      throw err;
    }
    return d;
  }

  close() {
    return this.session.close();
  }

  get page(): PageKind {
    return pageKind(this.obs.url);
  }

  async refresh() {
    this.obs = await this.session.observe();
    remember(this.memory, this.obs);
  }

  find(name: RegExp, role?: RegExp): ObservedElement | undefined {
    return this.obs.elements.find((e) => name.test(e.name) && (!role || role.test(e.role)));
  }

  need(name: RegExp, what: string, role?: RegExp): ObservedElement {
    const el = this.find(name, role);
    if (!el) throw new Blocked(`No ${what} was found on the ${this.page} page`);
    return el;
  }

  itemControl(action: 'add' | 'remove' | 'view', item: string): ObservedElement | undefined {
    const named = this.obs.elements.find((e) => {
      const c = controlItem(e.name);
      return c?.action === action && c.item === item;
    });
    // A whole card that links to the item's page is its view control.
    return named ?? (action === 'view' ? this.obs.elements.find((e) => e.role === 'link' && e.item === item) : undefined);
  }

  /**
   * Add one item from wherever the application offers it: the list, or else the item's own page.
   * Returns whether anything visibly changed, or undefined when there is no add control.
   */
  async addItem(item: string): Promise<boolean | undefined> {
    const direct = this.itemControl('add', item);
    if (direct) return this.click(direct);
    const open = this.itemControl('view', item) ?? this.obs.elements.find((e) => e.name === item && /link|button/.test(e.role));
    if (!open) return undefined;
    await this.click(open);
    const add = this.itemControl('add', item) ?? this.find(/^add to (cart|basket|bag)/i, /button/);
    const changed = add ? await this.click(add) : undefined;
    await this.toListing();
    return changed;
  }

  private record(action: AgentAction, target: ObservedElement | undefined) {
    this.steps.push(readableStep({ action, target }, this.ctx.account, this.ctx.targetUrl));
  }

  private async act(action: AgentAction, target?: ObservedElement) {
    if (this.ctx.signal.aborted) throw new Blocked('Cancelled');
    const verdict = reviewAction(action, target, this.ctx.policy, this.ctx.isSandbox);
    if (!verdict.allowed) throw new Blocked(`Refused by the safety policy: ${verdict.reason}`);
    const out = await this.session.execute(action);
    if (!out.ok) throw new Error(out.message ?? 'The browser could not perform the action');
    this.record(action, target);
    await this.refresh();
  }

  /** Clicks, keeps before-and-after pictures and says whether anything visible changed. */
  async click(el: ObservedElement): Promise<boolean> {
    const state = visibleState(this.obs);
    const before = await this.session.capture();
    this.memory.beforeAction = state;
    await this.act({ type: 'click', ref: el.ref, rationale: 'verification' }, el);
    this.lastShot = { caption: this.steps.at(-1)!, before, after: await this.session.capture() };
    return visibleState(this.obs) !== state;
  }

  async fill(el: ObservedElement, value: string) {
    await this.act({ type: 'fill', ref: el.ref, value, rationale: 'verification' }, el);
  }

  /** `value` may be a credential placeholder; the executor substitutes it. */
  async fillByName(name: RegExp, value: string, what: string) {
    await this.fill(this.need(name, what, /textbox|searchbox/), value);
  }

  async goto(url: string) {
    await this.act({ type: 'navigate', url, rationale: 'verification' });
  }

  async press(key: 'Enter') {
    this.memory.beforeAction = visibleState(this.obs);
    await this.act({ type: 'press', key, rationale: 'verification' });
  }

  async viewport(width: number, height: number) {
    await this.act({ type: 'set_viewport', width, height, rationale: 'verification' });
  }

  passwordField(): ObservedElement | undefined {
    return this.obs.elements.find((e) => e.inputType === 'password');
  }

  async submitLogin(username: string, password: string) {
    if (!this.passwordField()) throw new Blocked('No sign-in form was found');
    if (username) await this.fillByName(/user ?name|e-?mail|^user$/i, username, 'username field');
    if (password) await this.fill(this.passwordField()!, password);
    await this.click(this.need(/log ?in|sign ?in/i, 'sign-in button', /button/));
  }

  async signIn() {
    if (!this.passwordField()) return void (this.home = this.obs.url);
    if (!this.ctx.credentials) throw new Blocked('No test account was provided');
    await this.submitLogin('{{username}}', '{{password}}');
    if (this.passwordField()) throw new Blocked(`Sign-in did not succeed: ${this.obs.alerts.join(' | ') || 'still on the sign-in form'}`);
    this.home = this.obs.url;
  }

  items(): string[] {
    const names = this.obs.listItems.filter(Boolean).slice(0, 20);
    if (names.length === 0) throw new Blocked(`No list of items was found on the ${this.page} page`);
    return names;
  }

  /** Item names in the cart or order summary; empty when there is no such table. */
  lineNames(): string[] {
    const table = this.obs.tables.find((t) => t.headers.some((h) => /qty|quantity/i.test(h)) && t.headers.some((h) => /price/i.test(h)));
    return table?.rows.map((r) => r[0] ?? '').filter(Boolean) ?? [];
  }

  async toCart() {
    await this.click(this.need(/^cart\b|shopping[ -]?cart|^basket\b/i, 'cart link'));
  }

  /** Back to the signed-in start page, preferably the way a shopper would. */
  async toListing() {
    const back = this.find(/continue shopping|back to products|^catalog$|all items|^shop$/i);
    if (back) await this.click(back);
    if (!back || this.obs.listItems.length === 0) await this.goto(this.home);
  }
}
