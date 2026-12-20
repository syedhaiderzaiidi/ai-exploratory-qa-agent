import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';
import type { AgentAction, Observation, ObservedElement, Viewport } from '../shared/schemas.ts';
import { substituteCredentials, type Redactor } from './redact.ts';
import type { TargetPolicy } from './policy.ts';
import type { ApplicationAdapter } from './adapters/index.ts';
import { collectPageState, diffStates, messageLike, pathOf, toneOf, type PageState } from './oracles/state.ts';
import { collectLayout, type RawLayout } from './audit/layout.ts';

export interface BrowserSessionOptions {
  policy: TargetPolicy;
  redactor: Redactor;
  credentials?: { username: string; password: string };
  artifactsDir: string;
  viewport?: Viewport;
  /** How to read a specific application; omit for standard semantic markup. */
  adapter?: ApplicationAdapter;
  headless?: boolean;
  actionTimeoutMs?: number;
  navigationTimeoutMs?: number;
  /** Override for tests that simulate a broken browser installation. */
  executablePath?: string;
  /* ---- Guided regression (all optional; exploratory runs leave them unset) ---- */
  /** A person is driving: no request filtering or popup closing until `attended` is cleared. */
  attended?: boolean;
  /** Veto for a request the origin policy already allows. Returns why it is refused. */
  guard?: (request: { method: string; url: string; body: string | null }) => string | null;
  onResponse?: (status: number, url: string, resourceType: string) => void;
  /** Also offer clickable elements that are not buttons or links (options, column headers, cards). */
  broadControls?: boolean;
  limits?: { elements?: number; text?: number; rows?: number; tables?: number };
}

export class BrowserInfrastructureError extends Error {
  override name = 'BrowserInfrastructureError';
}

export interface ActionOutcome {
  ok: boolean;
  message?: string;
}

const MAX_TEXT = 1500;
const MAX_ELEMENTS = 60;
const DEFAULT_QUIET_MS = 400;
const IDLE_MS = 250;
const SCRIPTED_MS = 900;
/** Longer than a usual search-as-you-type delay. */
const TYPEAHEAD_MS = 1000;
const LOADING = '[aria-busy=true],[class*=skeleton i],[class*=spinner i],[class*=loading i]';

/**
 * The product's only way to touch a browser. It exposes a small, typed action
 * surface (navigate, click, fill, press, set_viewport) and enforces the target
 * policy on every request, popup, redirect and WebSocket.
 * No shell, filesystem or arbitrary script access is ever offered to a provider.
 */
export class BrowserSession {
  private browser!: Browser;
  private context!: BrowserContext;
  page!: Page;
  browserVersion = 'unknown';
  private pendingConsole: string[] = [];
  private pendingNetwork: string[] = [];
  readonly blockedRequests: string[] = [];
  readonly allConsoleErrors: string[] = [];
  readonly allNetworkFailures: string[] = [];
  private screenshotCount = 0;
  private lastElements: ObservedElement[] = [];
  private lastPage: { listItems: string[]; headings: string[] } = { listItems: [], headings: [] };
  /** v2: page state at the latest observation, and the one before it. */
  lastState: PageState | null = null;
  /** v2: page state at the latest observation; new messages are judged against it. */
  observedState: PageState | null = null;

  private readonly opts: BrowserSessionOptions;
  /** True while the operator drives the browser by hand (see BrowserSessionOptions.attended). */
  attended: boolean;
  private constructor(opts: BrowserSessionOptions) {
    this.opts = opts;
    this.attended = opts.attended ?? false;
  }

  /** The live page, for read-only local checks and for handing the browser to the operator. */
  get handle(): Page {
    return this.page;
  }

  /** Give the browser back to the agent: close extra tabs and forget what was logged meanwhile. */
  async endAttended() {
    for (const p of this.context.pages()) if (p !== this.page) await p.close().catch(() => {});
    this.attended = false;
    this.pendingConsole.length = 0;
    this.pendingNetwork.length = 0;
    this.allConsoleErrors.length = 0;
    this.allNetworkFailures.length = 0;
  }

  /** Main-frame navigations still waiting for an answer, and how many were refused. */
  private readonly openNavigations = new Set<Request>();
  private refusedNavigations = 0;

  private noteRefusal(request: Request) {
    try {
      if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) this.refusedNavigations += 1;
    } catch {
      /* a popup's request has no frame yet */
    }
  }

  static async launch(opts: BrowserSessionOptions): Promise<BrowserSession> {
    const s = new BrowserSession(opts);
    try {
      s.browser = await chromium.launch({
        headless: opts.headless ?? true,
        executablePath: opts.executablePath,
        timeout: 30_000,
      });
    } catch (err) {
      throw new BrowserInfrastructureError(`Browser failed to launch: ${(err as Error).message.split('\n')[0]}`);
    }
    s.browserVersion = `Chromium ${s.browser.version()}`;
    s.context = await s.browser.newContext({
      viewport: opts.viewport ?? { width: 1280, height: 800 },
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
      javaScriptEnabled: true,
    });
    s.context.setDefaultTimeout(opts.actionTimeoutMs ?? 5_000);
    s.context.setDefaultNavigationTimeout(opts.navigationTimeoutMs ?? 15_000);
    await s.context.route('**/*', async (route) => {
      const req = route.request();
      const url = req.url();
      if (s.attended) return route.continue();
      const navigation = req.isNavigationRequest();
      let isMainFrame = false;
      try {
        isMainFrame = navigation && req.frame() === s.page.mainFrame();
      } catch {
        /* a popup's request may not have an attached frame yet */
      }
      const allowed = navigation
        ? isMainFrame
          ? url === 'about:blank' || opts.policy.isNavigationAllowed(url)
          : opts.policy.isDocumentRequestAllowed(url)
        : opts.policy.isResourceAllowed(url);
      if (!allowed) {
        s.blockedRequests.push(s.opts.redactor.text(`${req.method()} ${trimUrl(url)}`));
        s.noteRefusal(req);
        return route.abort('blockedbyclient');
      }
      const veto = opts.guard?.({ method: req.method(), url, body: req.postData() });
      if (veto) {
        s.blockedRequests.push(s.opts.redactor.text(`${req.method()} ${trimUrl(url)} (${veto})`));
        if (navigation) s.noteRefusal(req);
        return route.abort('blockedbyclient');
      }
      if (!/^https?:\/\//i.test(url)) return route.continue();
      // Route handlers do not see redirect hops, so HTTP(S) requests are fetched one hop
      // at a time. A redirect is only passed to the browser if its target is allowed;
      // the browser's follow-up request then passes through this handler again.
      try {
        const response = await route.fetch({ maxRedirects: 0 });
        const location = response.headers()['location'];
        if (response.status() >= 300 && response.status() < 400 && location) {
          const next = new URL(location, url).toString();
          const nextAllowed = navigation
            ? isMainFrame
              ? opts.policy.isNavigationAllowed(next)
              : opts.policy.isDocumentRequestAllowed(next)
            : opts.policy.isResourceAllowed(next);
          if (!nextAllowed) {
            s.blockedRequests.push(s.opts.redactor.text(`redirect to ${trimUrl(next)} refused`));
            if (navigation) s.noteRefusal(req);
            return route.abort('blockedbyclient');
          }
        }
        return route.fulfill({ response });
      } catch {
        return route.abort('failed');
      }
    });
    await s.context.routeWebSocket(/.*/, (ws) => {
      const http = ws.url().replace(/^ws/, 'http');
      // A guarded session refuses sockets it cannot inspect unless the guard lets the upgrade through.
      if (s.attended || (opts.policy.isResourceAllowed(http) && !opts.guard?.({ method: 'WEBSOCKET', url: http, body: null }))) ws.connectToServer();
      else {
        s.blockedRequests.push(s.opts.redactor.text(`WS ${trimUrl(ws.url())}`));
        void ws.close();
      }
    });
    s.page = await s.context.newPage();
    s.context.on('page', (p) => {
      if (p !== s.page && !s.attended) {
        s.blockedRequests.push(s.opts.redactor.text(`popup ${trimUrl(p.url())} closed`));
        void p.close().catch(() => {});
      }
    });
    s.attachListeners(s.page);
    return s;
  }

  private attachListeners(page: Page) {
    const r = this.opts.redactor;
    page.on('request', (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) this.openNavigations.add(req);
    });
    page.on('requestfinished', (req) => this.openNavigations.delete(req));
    page.on('requestfailed', (req) => this.openNavigations.delete(req));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/net::ERR_BLOCKED_BY_CLIENT/.test(text)) return; // our own policy blocks
      // Resource-load failures are classified by the response listener instead,
      // so expected 4xx validation responses do not count twice as console errors.
      if (text.startsWith('Failed to load resource')) return;
      this.push('console', r.text(text.slice(0, 400)));
    });
    page.on('pageerror', (err) => this.push('console', r.text(`Uncaught ${err.name}: ${err.message}`.slice(0, 400))));
    page.on('requestfailed', (req) => {
      const reason = req.failure()?.errorText ?? 'failed';
      // Aborted requests are cancellations (the page moved on), not failures.
      if (reason.includes('ERR_BLOCKED_BY_CLIENT') || reason.includes('ERR_ABORTED')) return;
      this.push('network', r.text(`${req.method()} ${trimUrl(req.url())} — ${reason}`));
    });
    page.on('response', (res) => {
      const status = res.status();
      const type = res.request().resourceType();
      if (!this.attended) this.opts.onResponse?.(status, res.url(), type);
      const failed = status >= 500 || (status >= 400 && (type !== 'document' || status === 404 || status === 410));
      if (failed) this.push('network', r.text(`${res.request().method()} ${trimUrl(res.url())} — HTTP ${status}`));
    });
  }

  private push(kind: 'console' | 'network', msg: string) {
    if (kind === 'console') {
      this.pendingConsole.push(msg);
      this.allConsoleErrors.push(msg);
    } else {
      this.pendingNetwork.push(msg);
      this.allNetworkFailures.push(msg);
    }
  }

  get viewport(): Viewport {
    return this.page.viewportSize() ?? { width: 1280, height: 800 };
  }

  get currentUrl(): string {
    return this.page.url();
  }

  /** Capture a redacted, bounded view of the current page. */
  async observe(): Promise<Observation> {
    await this.page.waitForLoadState('domcontentloaded').catch(() => {});
    const raw = await this.page.evaluate(
      ({ maxText, maxElements, maxRows, maxTables, broad, adapter }) => {
        const visible = (el: Element) => {
          const r = (el as HTMLElement).getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
        };
        const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
        document.querySelectorAll('[data-qa-ref]').forEach((e) => e.removeAttribute('data-qa-ref'));
        const labelFor = (el: Element): string => {
          const aria = el.getAttribute('aria-label');
          if (aria) return clean(aria);
          const id = el.getAttribute('id');
          if (id) {
            const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (l) return clean(l.textContent);
          }
          const wrap = el.closest('label');
          if (wrap) {
            const copy = wrap.cloneNode(true) as HTMLElement;
            copy.querySelectorAll('input,select,textarea').forEach((n) => n.remove());
            return clean(copy.textContent);
          }
          return clean((el as HTMLInputElement).placeholder || el.getAttribute('title') || el.getAttribute('name'));
        };
        const roleOf = (el: Element): string => {
          const explicit = el.getAttribute('role');
          if (explicit) return explicit;
          const tag = el.tagName.toLowerCase();
          if (tag === 'a') return 'link';
          if (tag === 'button') return 'button';
          if (tag === 'select') return 'combobox';
          if (tag === 'textarea') return 'textbox';
          if (tag === 'input') {
            const t = (el as HTMLInputElement).type;
            if (t === 'submit' || t === 'button') return 'button';
            if (t === 'checkbox') return 'checkbox';
            if (t === 'radio') return 'radio';
            if (t === 'search') return 'searchbox';
            return 'textbox';
          }
          return tag;
        };
        // Without an adapter, repeated product-like blocks and basket lines are recognised
        // by their shape: one name and at least one price; a line also shows a quantity.
        const boxes = adapter?.item ? [] : findItemBoxes();
        function findItemBoxes() {
          const money = /(?:[$€£]\s?\d[\d,]*(?:\.\d{2})?|\d[\d,]*[.,]\d{2}\s?[€£])/;
          const nameIn = (box: Element): string => {
            const distinct = (xs: string[]) => [...new Set(xs.filter(Boolean))];
            const within = (sel: string) => [...(box.matches(sel) ? [box] : []), ...Array.from(box.querySelectorAll(sel))];
            const headings = distinct(within('h2,h3,h4,h5').map((h) => clean(h.textContent)));
            if (headings.length) return headings.length === 1 ? headings[0]! : '';
            const links = distinct(within('a[href]').map((a) => clean(a.textContent)).filter((t) => !money.test(t)));
            if (links.length) return links.length === 1 ? links[0]! : '';
            const alts = distinct(within('img[alt]').map((i) => clean(i.getAttribute('alt'))));
            if (alts.length) return alts.length === 1 ? alts[0]! : '';
            return counted(box) ?? '';
          };
          function counted(box: Element): string | undefined {
            const first = box.tagName === 'LI' ? clean(box.firstElementChild?.textContent) : '';
            return /^\d{1,3}\s?[×]\s?(.+)$/.exec(first)?.[1];
          }
          const quantityIn = (box: Element): string | undefined => {
            const field = box.querySelector('input[type=number],input[name*=qty i],input[name*=quantity i],input[aria-label*=quantity i],select[name*=quantity i]') as HTMLInputElement | null;
            if (field) return clean(field.value);
            const bare = Array.from(box.querySelectorAll('*')).find((e) => !e.children.length && /^\d{1,3}$/.test(clean(e.textContent)));
            if (bare) return clean(bare.textContent);
            const times = /(?:[×]\s?(\d{1,3})\b|\b(\d{1,3})\s?[×]|\b(?:qty|quantity):?\s*(\d{1,3})\b)/i.exec((box as HTMLElement).innerText);
            return times ? (times[1] ?? times[2] ?? times[3]) : undefined;
          };
          const candidates = Array.from(
            document.querySelectorAll('a[href],li,article,[class*=card i],[class*=product i],[class*=item i],[class*=line i],[class*=row i]'),
          ).filter((el) => visible(el) && !el.closest('header,nav,footer,table') && money.test(el.textContent ?? '') && clean(el.textContent).length < 400 && nameIn(el) !== '');
          return candidates
            .filter((el) => !candidates.some((other) => other !== el && other.contains(el)))
            .slice(0, 50)
            .map((el) => {
              const amounts = Array.from(el.querySelectorAll('*'))
                .filter((e) => money.test(e.textContent ?? '') && !Array.from(e.children).some((c) => money.test(c.textContent ?? '')))
                .map((e) => money.exec(e.textContent ?? '')![0]);
              const shown = amounts.length ? amounts : [money.exec(el.textContent ?? '')![0]];
              return { el, name: nameIn(el), amounts: shown, quantity: quantityIn(el), lineAmountOnly: shown.length === 1 && counted(el) !== undefined };
            });
        }
        const itemName = (el: Element): string => {
          if (!adapter?.item) return boxes.find((b) => b.el.contains(el))?.name ?? '';
          const box = el.closest(adapter.item.container);
          return box ? clean(box.querySelector(adapter.item.name)?.textContent) : '';
        };
        // On a single item's own page its add button belongs to that item.
        const pageItem = !adapter && !boxes.length && document.querySelectorAll('h1').length === 1 ? clean(document.querySelector('h1')!.textContent) : '';
        const standard = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link]';
        const widgets = ',[role=option],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=checkbox],[role=combobox],[role=columnheader],th,summary,[onclick]';
        let nodes = Array.from(document.querySelectorAll(broad ? standard + widgets : standard)).filter(visible);
        if (broad) {
          // Script-rendered controls often show themselves only through the pointer cursor.
          const pointer = Array.from(document.querySelectorAll('body *')).filter(
            (el) => getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement!).cursor !== 'pointer' && !el.closest(standard) && !el.querySelector(standard) && visible(el),
          );
          nodes = [...new Set([...nodes, ...pointer])].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
        }
        const elements = nodes.slice(0, maxElements).map((el, i) => {
          const ref = `e${i + 1}`;
          el.setAttribute('data-qa-ref', ref);
          const tag = el.tagName.toLowerCase();
          const input = el as HTMLInputElement;
          const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
          const isButtonInput = tag === 'input' && (input.type === 'submit' || input.type === 'button');
          let name = isButtonInput
            ? clean(el.getAttribute('aria-label') || input.value || el.getAttribute('name'))
            : isField
              ? labelFor(el)
              : clean(el.getAttribute('aria-label') || (el as HTMLElement).innerText || input.value || el.getAttribute('title'));
          if (!name && adapter?.nameAttribute) name = clean(el.getAttribute(adapter.nameAttribute));
          const options = tag === 'select' ? Array.from((el as HTMLSelectElement).options).slice(0, 20).map((o) => `${o.value}: ${clean(o.textContent)}`.slice(0, 80)) : undefined;
          return {
            ref,
            tag,
            role: roleOf(el),
            name: name.slice(0, 120),
            inputType: tag === 'input' ? input.type : undefined,
            value: isField && input.type !== 'password' ? clean(input.value).slice(0, 120) : undefined,
            href: tag === 'a' ? (el as HTMLAnchorElement).href : undefined,
            disabled: (el as HTMLButtonElement).disabled || undefined,
            options,
          };
        });
        // Controls inside a repeated item ("Add to cart", "Remove") get the item's name,
        // so a provider can tell them apart and replay can find the same one again.
        const unlabelled = new Map<string, number>();
        const items: Array<string | undefined> = [];
        elements.forEach((e, i) => {
          const item = itemName(nodes[i]!) || (e.role === 'button' && /^add( to (cart|basket|bag))?$/i.test(e.name) ? pageItem : '');
          if (!e.name) {
            const key = `${item}|${e.role}`;
            unlabelled.set(key, (unlabelled.get(key) ?? 0) + 1);
            e.name = `unlabelled ${e.role} ${unlabelled.get(key)}`;
          }
          if (item && !e.name.includes(item)) e.name = `${e.name} (${item})`.slice(0, 120);
          items[i] = item || undefined;
        });
        const tables = Array.from(document.querySelectorAll('table')).slice(0, maxTables).map((t) => ({
          headers: Array.from(t.querySelectorAll('thead th')).map((c) => clean(c.textContent)),
          rows: Array.from(t.querySelectorAll('tbody tr')).slice(0, maxRows).map((r) =>
            Array.from(r.querySelectorAll('td,th')).map((c) => {
              const field = c.querySelector('input:not([type=hidden]),select,textarea') as HTMLInputElement | null;
              return field ? clean(field.value) : clean(c.textContent);
            }),
          ),
          footer: Array.from(t.querySelectorAll('tfoot tr')).map((r) => Array.from(r.querySelectorAll('td,th')).map((c) => clean(c.textContent))),
        }));
        const lines = adapter?.lineItems;
        if (lines) {
          const rows = Array.from(document.querySelectorAll(lines.row)).filter(visible).slice(0, 30);
          const cell = (r: Element, sel: string) => clean(r.querySelector(sel)?.textContent);
          const footer = lines.totals
            .map((sel) => clean(document.querySelector(sel)?.textContent))
            .filter(Boolean)
            .map((text) => text.split(/:\s*/));
          if (rows.length)
            tables.push({ headers: ['Item', 'Price', 'Quantity'], rows: rows.map((r) => [cell(r, lines.name), cell(r, lines.price), cell(r, lines.quantity)]), footer });
        }
        const lineBoxes = boxes.filter((b) => b.quantity !== undefined);
        if (lineBoxes.length && !tables.some((t) => t.headers.some((h) => /qty|quantity/i.test(h)) && t.headers.some((h) => /price/i.test(h)))) {
          const withSubtotal = lineBoxes.every((b) => b.amounts.length > 1 || b.lineAmountOnly);
          const label = /^(order\s+)?(sub\s?total|grand total|total|tax|vat|shipping|delivery)\b/i;
          const amount = /-?[$€£]\s?\d[\d,]*\.\d{2}|\d[\d,]*[.,]\d{2}\s?[€£]/;
          const summaries = Array.from(document.querySelectorAll('main *, [class*=summary i], [class*=total i]')).filter((el) => {
            const text = clean((el as HTMLElement).innerText);
            return text.length < 60 && label.test(text) && amount.test(text) && visible(el) && !el.closest('table') && !lineBoxes.some((b) => b.el.contains(el));
          });
          tables.unshift({
            headers: ['Item', 'Price', 'Quantity', ...(withSubtotal ? ['Subtotal'] : [])],
            rows: lineBoxes.map((b) => [b.name, b.lineAmountOnly ? '' : b.amounts[0]!, b.quantity!, ...(withSubtotal ? [b.amounts.at(-1)!] : [])]),
            footer: [...new Set(summaries)]
              .filter((el) => !summaries.some((other) => other !== el && el.contains(other)))
              .map((el) => {
                const text = clean((el as HTMLElement).innerText);
                return [label.exec(text)![0], amount.exec(text)![0]];
              }),
          });
        }
        const cards = boxes.filter((b) => b.quantity === undefined);
        const itemBoxes = adapter?.item ? Array.from(document.querySelectorAll(adapter.item.container)).filter(visible).slice(0, 50) : [];
        const headingSelector = adapter?.headingSelector ? `h1,h2,h3,${adapter.headingSelector}` : 'h1,h2,h3';
        const main = document.querySelector('main') ?? document.body;
        const roleAlerts = Array.from(document.querySelectorAll('[role=alert]')).filter(visible);
        // Messages shown next to a field, whether by the page or by the browser, are rejections too.
        const fieldMessages = Array.from(document.querySelectorAll('[class*=field-error i],[class*=error-message i],[class*=form-error i],[class*=invalid-feedback i],[class$=-error i],.error'))
          .filter((el) => visible(el) && !el.matches('input,select,textarea,form') && !el.querySelector('input,select,textarea') && !roleAlerts.some((a) => a.contains(el) || el.contains(a)))
          .map((el) => clean(el.textContent))
          .filter((t) => t && t.length <= 200)
          .map((t) => `Field message: ${t}`);
        const nativeMessages = Array.from(document.querySelectorAll('form:not([novalidate]) :is(input,select,textarea):user-invalid'))
          .filter(visible)
          .map((el) => `Browser validation: ${labelFor(el)}: ${(el as HTMLInputElement).validationMessage}`);
        const outsideText =
          main === document.body
            ? ''
            : clean(
                Array.from(document.querySelectorAll('header,footer,[class*=toast i],[class*=snackbar i],[class*=notification i]'))
                  .filter((el) => visible(el) && !main.contains(el))
                  .map((el) => (el as HTMLElement).innerText)
                  .join(' | '),
              ).slice(0, 400);
        function listing() {
          if (adapter?.item)
            return {
              listItems: itemBoxes.map((b) => clean(b.querySelector(adapter.item!.name)?.textContent)),
              listPrices: itemBoxes.map((b) => clean(b.querySelector(adapter.item!.price)?.textContent)),
            };
          const headed = Array.from(main.querySelectorAll('article h2, article h3, [role=listitem] h2, [role=listitem] h3'))
            .filter(visible)
            .map((h) => clean(h.textContent))
            .slice(0, 50);
          if (headed.length || !cards.length) return { listItems: headed, listPrices: undefined };
          return { listItems: cards.map((c) => c.name), listPrices: cards.map((c) => c.amounts[0]!) };
        }
        return {
          outsideText: outsideText || undefined,
          url: location.href,
          title: document.title,
          headings: Array.from(document.querySelectorAll(headingSelector)).filter(visible).slice(0, 30).map((h) => clean(h.textContent)),
          alerts: [...roleAlerts.map((a) => clean(a.textContent)), ...new Set(fieldMessages), ...nativeMessages].slice(0, 10),
          statusMessages: Array.from(document.querySelectorAll('[role=status]')).filter(visible).map((a) => clean(a.textContent)).slice(0, 10),
          textExcerpt: clean((main as HTMLElement).innerText).slice(0, maxText),
          elements: elements.map((e, i) => ({ ...e, item: items[i] })),
          tables,
          ...listing(),
          viewport: { width: window.innerWidth, height: window.innerHeight },
          horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        };
      },
      {
        maxText: this.opts.limits?.text ?? MAX_TEXT,
        maxElements: this.opts.limits?.elements ?? MAX_ELEMENTS,
        maxRows: this.opts.limits?.rows ?? 30,
        maxTables: this.opts.limits?.tables ?? 3,
        broad: this.opts.broadControls ?? false,
        adapter: this.opts.adapter ?? null,
      },
    );
    const r = this.opts.redactor;
    const previous = this.observedState;
    const state = await this.state();
    this.observedState = state;
    const obs: Observation = {
      ...r.value(raw),
      elements: raw.elements.map((e) => r.value(e) as ObservedElement),
      newConsoleErrors: this.pendingConsole.splice(0),
      newNetworkFailures: this.pendingNetwork.splice(0),
    };
    if (state) {
      // Messages that just appeared on the same page. A refusal shown without role="alert"
      // or a known class is still a refusal: it joins the alerts so every check sees it.
      const fresh = previous && pathOf(previous.url) === pathOf(state.url) ? diffStates(previous, state).appeared.filter(messageLike) : [];
      for (const b of fresh) {
        if (toneOf(b) === 'error' && !obs.alerts.some((a) => a.includes(b.text) || b.text.includes(a.replace(/^[^:]*: /, '')))) obs.alerts.push(r.text(`Message: ${b.text}`));
      }
      obs.alerts = obs.alerts.slice(0, 12);
      Object.assign(obs, compactState(state, fresh.map((b) => b.text), r));
    }
    this.lastElements = obs.elements;
    this.lastPage = { listItems: raw.listItems, headings: raw.headings };
    return obs;
  }

  /** v2: full page state (messages, fields and validity, dialogs, busy indicators, counters, quantities). */
  async state(): Promise<PageState | null> {
    try {
      const s = await this.page.evaluate(collectPageState);
      const r = this.opts.redactor;
      const clean: PageState = { ...s, url: r.text(s.url), blocks: s.blocks.map((b) => ({ ...b, text: r.text(b.text) })), fields: s.fields.map((f) => ({ ...f, value: r.text(f.value) })) };
      this.lastState = clean;
      return clean;
    } catch {
      return null;
    }
  }

  /** v2: wait until busy indicators go away or the limit passes; returns how long it waited. */
  async waitWhileBusy(limitMs: number): Promise<{ waitedMs: number; state: PageState | null }> {
    const start = Date.now();
    let s = await this.state();
    while (s && s.busy.length && Date.now() - start < limitMs) {
      await this.page.waitForTimeout(250);
      s = await this.state();
    }
    return { waitedMs: Date.now() - start, state: s };
  }

  /** v2: raw layout measurements for the deterministic visual audit. */
  async layout(): Promise<RawLayout | null> {
    try {
      const raw = await this.page.evaluate(collectLayout);
      return { ...raw, url: this.opts.redactor.text(raw.url) };
    } catch {
      return null;
    }
  }

  /** Name and picture of each item on the page, where the adapter says what an item is. */
  async itemImages(): Promise<Array<{ name: string; src: string }>> {
    const item = this.opts.adapter?.item;
    const raw = !item
      ? await this.page.evaluate(
          ({ names, heading }) => {
            const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
            const main = document.querySelector('main') ?? document.body;
            if (heading) {
              const src = main.querySelector('img')?.getAttribute('src');
              return src ? [{ name: heading, src }] : [];
            }
            return names.flatMap((name) => {
              const title = Array.from(main.querySelectorAll('h2,h3,h4,h5')).find((h) => clean(h.textContent) === name);
              let box: Element | null | undefined = title;
              while (box && box !== main && !box.querySelector('img')) box = box.parentElement;
              const src = box && box !== main ? box.querySelector('img')?.getAttribute('src') : undefined;
              return src ? [{ name, src }] : [];
            });
          },
          { names: this.lastPage.listItems, heading: this.lastPage.listItems.length ? undefined : this.lastPage.headings[0] },
        )
      : await this.page.evaluate(
          ({ container, name }) =>
            Array.from(document.querySelectorAll(container)).flatMap((box) => {
              const src = box.querySelector('img')?.getAttribute('src');
              return src ? [{ name: (box.querySelector(name)?.textContent ?? '').trim(), src }] : [];
            }),
          item,
        );
    return raw.map((x) => ({ name: this.opts.redactor.text(x.name), src: this.opts.redactor.text(x.src) }));
  }

  elementByRef(ref: string): ObservedElement | undefined {
    return this.lastElements.find((e) => e.ref === ref);
  }

  async execute(action: AgentAction): Promise<ActionOutcome> {
    const policy = this.opts.policy;
    const refusedBefore = this.refusedNavigations;
    try {
      switch (action.type) {
        case 'navigate': {
          const url = policy.resolve(action.url);
          // Going to the current address again is a reload; with a #fragment, goto alone would not load anything.
          if (url === this.page.url() && url.includes('#')) await this.page.reload({ waitUntil: 'domcontentloaded' });
          else await this.page.goto(url, { waitUntil: 'domcontentloaded' });
          await this.quiet();
          break;
        }
        case 'click':
          await this.page.locator(`[data-qa-ref="${action.ref}"]`).click();
          break;
        case 'double_click':
          // Two real clicks 60 ms apart: what an impatient user does to a slow button.
          await this.page.locator(`[data-qa-ref="${action.ref}"]`).dblclick({ delay: 60 });
          break;
        case 'history':
          if (action.direction === 'reload') await this.page.reload({ waitUntil: 'domcontentloaded' });
          else if (action.direction === 'back') await this.page.goBack({ waitUntil: 'domcontentloaded' });
          else await this.page.goForward({ waitUntil: 'domcontentloaded' });
          await this.settle();
          break;
        case 'fill': {
          const field = this.page.locator(`[data-qa-ref="${action.ref}"]`);
          if (this.elementByRef(action.ref)?.tag === 'select') {
            await field.selectOption(action.value);
            await this.quiet();
          } else {
            await field.fill(substituteCredentials(action.value, this.opts.credentials));
            // Search-as-you-type and live validation re-render after typing.
            const search = this.elementByRef(action.ref)?.role === 'searchbox';
            if (!this.opts.adapter) await this.quiet(search ? TYPEAHEAD_MS : undefined);
          }
          break;
        }
        case 'press':
          await this.page.keyboard.press(action.key === 'Space' ? ' ' : action.key);
          break;
        case 'set_viewport':
          await this.page.setViewportSize({ width: action.width, height: action.height });
          break;
        default:
          return { ok: true };
      }
    } catch (err) {
      return { ok: false, message: this.opts.redactor.text((err as Error).message.split('\n')[0] ?? 'action failed') };
    }
    await this.navigationsDecided(action);
    // Redirect guard: the route handler blocks off-origin loads, but we also
    // verify where we ended up so a redirect can never leave us on a foreign page.
    const refused = this.refusedNavigations > refusedBefore;
    if (refused || (!policy.isNavigationAllowed(this.page.url()) && this.page.url() !== 'about:blank')) {
      const where = refused ? 'a navigation was refused' : trimUrl(this.page.url());
      await this.page.goto('about:blank').catch(() => {});
      return { ok: false, message: `Left the authorized scope (${where}); returned to a blank page.` };
    }
    return { ok: true };
  }

  /** A click can return before its navigation has been allowed or refused. */
  private async navigationsDecided(action: AgentAction) {
    if (action.type !== 'click' && action.type !== 'press' && action.type !== 'double_click') return;
    const deadline = Date.now() + 5_000;
    do await this.page.waitForTimeout(50);
    while (this.openNavigations.size && Date.now() < deadline);
    await this.settle();
  }

  private async settle() {
    await this.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
    await this.page.waitForLoadState('load', { timeout: 3_000 }).catch(() => {});
    await this.quiet();
  }

  /** Client-rendered apps: wait for the DOM to stop changing and loading markers to go (bounded at 5 s). */
  private async quiet(patienceMs?: number) {
    const ms = this.opts.adapter ? this.opts.adapter.settleQuietMs : DEFAULT_QUIET_MS;
    if (!ms) return;
    const loading = this.opts.adapter ? '' : LOADING;
    await this.page
      .evaluate(
        ({ quietMs, loading, patienceMs, IDLE, SCRIPTED }) =>
          new Promise<void>((resolve) => {
            // A script-rendered page may answer late without changing anything first; a server-rendered
            // one that is not changing needs far less patience.
            const scripted = document.querySelector('script[type=module],#root,#app,#__next') !== null;
            const patience = patienceMs ?? (scripted ? SCRIPTED : 0);
            let timer = setTimeout(settled, loading ? patience || IDLE : quietMs);
            const observer = new MutationObserver(() => {
              clearTimeout(timer);
              timer = setTimeout(settled, loading ? Math.max(quietMs, patience) : quietMs);
            });
            // A still skeleton or spinner is not a finished page.
            function settled() {
              const busy =
                loading &&
                (Array.from(document.querySelectorAll(loading)).some((e) => (e as HTMLElement).offsetParent !== null) ||
                  Array.from(document.querySelectorAll('button:disabled')).some((e) => /(…|\.\.\.)$/.test((e.textContent ?? '').trim())));
              if (busy) timer = setTimeout(settled, 100);
              else done();
            }
            const limit = setTimeout(done, 5_000);
            observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
            function done() {
              clearTimeout(timer);
              clearTimeout(limit);
              observer.disconnect();
              resolve();
            }
          }),
        { quietMs: ms, loading, patienceMs, IDLE: IDLE_MS, SCRIPTED: SCRIPTED_MS },
      )
      .catch(() => {});
  }

  /** Screenshot with password fields and credential-bearing inputs masked. */
  async screenshot(label: string): Promise<string | undefined> {
    const image = await this.capture();
    if (!image) return undefined;
    this.screenshotCount += 1;
    return saveImage(this.opts.artifactsDir, `${String(this.screenshotCount).padStart(3, '0')}-${label}`, image);
  }

  /** The same masked screenshot, held in memory until it is known to be needed. */
  async capture(fullPage = false): Promise<Buffer | undefined> {
    try {
      const secrets = [this.opts.credentials?.username, this.opts.credentials?.password].filter((s): s is string => !!s && s.length >= 3);
      await this.page.evaluate((values) => {
        document.querySelectorAll('[data-qa-mask]').forEach((el) => el.removeAttribute('data-qa-mask'));
        document.querySelectorAll('input,textarea,[contenteditable]').forEach((el) => {
          const isInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
          const v = isInput ? (el as HTMLInputElement).value : (el.textContent ?? '');
          const isPwd = el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'password';
          if (isPwd || (v && values.some((s) => v.includes(s)))) el.setAttribute('data-qa-mask', '1');
        });
      }, secrets);
      return await this.page.screenshot({
        fullPage,
        mask: [this.page.locator('[data-qa-mask="1"]'), this.page.locator('input[type=password]')],
        maskColor: '#1d2433',
        timeout: 10_000,
      });
    } catch {
      return undefined;
    }
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    await this.browser?.close().catch(() => {});
  }
}

export async function saveImage(dir: string, name: string, image: Buffer): Promise<string | undefined> {
  try {
    await mkdir(dir, { recursive: true });
    const file = `${name.replace(/[^a-z0-9-]/gi, '-').slice(0, 48)}.png`;
    await writeFile(path.join(dir, file), image);
    return file;
  } catch {
    return undefined;
  }
}

function trimUrl(url: string): string {
  return url.length > 160 ? `${url.slice(0, 157)}...` : url;
}

/** The parts of a page state worth showing a model, compactly. */
function compactState(s: PageState, fresh: string[], r: Redactor): Partial<Observation> {
  const fieldLine = (f: PageState['fields'][number]) =>
    [
      `${f.name || f.key} [${f.type}]`,
      f.value ? `="${f.value.slice(0, 60)}"` : '=empty',
      f.required ? 'required' : '',
      f.maxLength !== undefined ? `maxlength=${f.maxLength}` : '',
      f.userInvalid || f.ariaInvalid ? `INVALID${f.validationMessage ? `: ${f.validationMessage}` : ''}` : '',
      f.disabled ? 'disabled' : '',
      !f.labelled && f.placeholder ? 'placeholder-only label' : '',
    ]
      .filter(Boolean)
      .join(' ');
  const out: Partial<Observation> = {};
  if (s.fields.length) out.fields = s.fields.slice(0, 25).map((f) => r.text(fieldLine(f)));
  if (fresh.length) out.newMessages = fresh.slice(0, 8).map((t) => r.text(t.slice(0, 200)));
  if (s.busy.length) out.busy = s.busy;
  if (s.dialogs.length) out.dialogs = s.dialogs.map((d) => r.text(d));
  if (s.counters.length) out.counters = s.counters.map((c) => `${c.label}: ${c.value}`);
  if (s.quantities.length) out.quantities = s.quantities.slice(0, 15).map((q) => `${q.item || 'item'} × ${q.value}`);
  if (s.focused) out.focus = r.text(s.focused);
  return out;
}
