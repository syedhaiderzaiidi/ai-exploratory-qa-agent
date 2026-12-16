/**
 * Page state as a person would judge it: the messages on screen, what each form
 * field holds and whether the browser considers it valid, open dialogs, busy
 * indicators, small counters (a basket badge), item quantities and focus.
 *
 * `collectPageState` runs inside the page (it must stay self-contained: Playwright
 * serialises it). Everything else here is pure and is unit-tested without a browser.
 * Nothing in this file knows about any particular application.
 */

export type BlockKind = 'alert' | 'status' | 'dialog' | 'toast' | 'field-error' | 'heading' | 'text';
export type Tone = 'error' | 'success' | 'neutral';

export interface TextBlock {
  text: string;
  kind: BlockKind;
  /** Red-ish text or an error/danger/invalid class. */
  errorStyled: boolean;
  /** Green-ish text or a success class. */
  successStyled: boolean;
  /** Name of the form field this message sits beside or describes, if any. */
  field?: string;
}

export interface FieldState {
  /** Stable within a page: id, name or position. */
  key: string;
  name: string;
  tag: string;
  type: string;
  /** Typed content. Password values are reduced to their length. */
  value: string;
  required: boolean;
  /** `validity.valid === false` (read without firing events). */
  invalid: boolean;
  /** The browser has shown the user this field as invalid (:user-invalid). */
  userInvalid: boolean;
  ariaInvalid: boolean;
  validationMessage: string;
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  min?: string;
  max?: string;
  inputMode?: string;
  placeholder?: string;
  /** Has a programmatic label other than its placeholder. */
  labelled: boolean;
  disabled: boolean;
  readOnly: boolean;
  /** Edited since the page set it (value differs from its default): an unsubmitted change. */
  dirty?: boolean;
  checked?: boolean;
  /** Text of elements referenced by aria-describedby. */
  describedBy?: string;
}

export interface Counter {
  label: string;
  value: number;
}

export interface Quantity {
  item: string;
  value: number;
  /** Typed but not yet applied by the page. */
  dirty?: boolean;
}

export interface PageState {
  url: string;
  title: string;
  headings: string[];
  blocks: TextBlock[];
  fields: FieldState[];
  /** Number of visible forms. */
  forms: number;
  dialogs: string[];
  busy: string[];
  counters: Counter[];
  quantities: Quantity[];
  /** Quantity fields whose content is not a number (so totals cannot be compared). */
  unreadableQuantities?: number;
  focused?: string;
  disabledButtons: string[];
}

/* ------------------------------------------------------------------ */
/* In-page collector                                                   */
/* ------------------------------------------------------------------ */

export function collectPageState(): PageState {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const rgb = (c: string) => (/rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c) ?? []).slice(1).map(Number);
  const reddish = (c: string) => {
    const [r = 0, g = 0, b = 0] = rgb(c);
    return r >= 150 && r > g * 1.6 && r > b * 1.6;
  };
  const greenish = (c: string) => {
    const [r = 0, g = 0, b = 0] = rgb(c);
    return g >= 100 && g > r * 1.4 && g > b * 1.2;
  };
  const classOf = (el: Element) => (typeof el.className === 'string' ? el.className : '') + ' ' + (el.parentElement && typeof el.parentElement.className === 'string' ? el.parentElement.className : '');
  const labelOf = (el: Element): { name: string; labelled: boolean } => {
    const aria = el.getAttribute('aria-label');
    if (aria && clean(aria)) return { name: clean(aria), labelled: true };
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
      if (t) return { name: t, labelled: true };
    }
    const id = el.getAttribute('id');
    if (id) {
      const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (l && clean(l.textContent)) return { name: clean(l.textContent), labelled: true };
    }
    const wrap = el.closest('label');
    if (wrap) {
      const copy = wrap.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('input,select,textarea').forEach((n) => n.remove());
      if (clean(copy.textContent)) return { name: clean(copy.textContent), labelled: true };
    }
    const title = el.getAttribute('title');
    if (title && clean(title)) return { name: clean(title), labelled: true };
    return { name: clean((el as HTMLInputElement).placeholder || el.getAttribute('name') || el.getAttribute('id')), labelled: false };
  };

  const fieldEls = Array.from(document.querySelectorAll('input:not([type=hidden]),select,textarea')).filter(visible).slice(0, 80);
  const fields = fieldEls.map((el, i) => {
    const input = el as HTMLInputElement;
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? input.type : tag;
    const { name, labelled } = labelOf(el);
    const describedBy = el.getAttribute('aria-describedby');
    const value =
      type === 'password'
        ? `[${input.value.length} characters]`
        : type === 'checkbox' || type === 'radio'
          ? String(input.checked)
          : tag === 'select'
            ? clean((el as HTMLSelectElement).selectedOptions[0]?.textContent ?? input.value)
            : input.value;
    return {
      key: el.id || el.getAttribute('name') || `${tag}#${i}`,
      name: name.slice(0, 120),
      tag,
      type,
      value: value.slice(0, 300),
      required: input.required || el.getAttribute('aria-required') === 'true',
      invalid: !!input.validity && !input.validity.valid,
      userInvalid: (() => {
        try {
          return el.matches(':user-invalid');
        } catch {
          return false;
        }
      })(),
      ariaInvalid: el.getAttribute('aria-invalid') === 'true',
      validationMessage: clean(input.validationMessage).slice(0, 200),
      maxLength: tag !== 'select' && input.maxLength >= 0 ? input.maxLength : undefined,
      minLength: tag !== 'select' && input.minLength >= 0 ? input.minLength : undefined,
      pattern: input.getAttribute('pattern') ?? undefined,
      min: input.getAttribute('min') ?? undefined,
      max: input.getAttribute('max') ?? undefined,
      inputMode: input.getAttribute('inputmode') ?? undefined,
      placeholder: input.getAttribute('placeholder') ?? undefined,
      labelled,
      disabled: input.disabled,
      readOnly: input.readOnly,
      dirty:
        tag === 'select'
          ? Array.from((el as HTMLSelectElement).options).some((o) => o.selected !== o.defaultSelected)
          : type === 'checkbox' || type === 'radio'
            ? input.checked !== input.defaultChecked
            : type === 'password' || type === 'file'
              ? false
              : input.value !== input.defaultValue,
      checked: type === 'checkbox' || type === 'radio' ? input.checked : undefined,
      describedBy: describedBy ? clean(describedBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')).slice(0, 200) || undefined : undefined,
    };
  });

  // Every visible element that directly holds text becomes one block (its own innerText when short).
  const seen = new Set<Element>();
  const blocks: TextBlock[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && blocks.length < 400; n = walker.nextNode()) {
    if (!clean(n.textContent)) continue;
    let el = n.parentElement;
    if (!el || el.closest('script,style,noscript,template,option,select,textarea')) continue;
    // Climb inline wrappers so "<p>Total: <b>€5</b></p>" is one block.
    while (el.parentElement && el.parentElement !== document.body && getComputedStyle(el).display.startsWith('inline') && clean(el.parentElement.innerText).length <= 300) el = el.parentElement;
    if (seen.has(el) || !visible(el)) continue;
    seen.add(el);
    const text = clean((el as HTMLElement).innerText).slice(0, 300);
    if (!text) continue;
    const cls = classOf(el);
    const st = getComputedStyle(el);
    const kind = el.closest('[role=alert],[role=alertdialog],[aria-live=assertive]')
      ? 'alert'
      : el.closest('dialog[open],[role=dialog],[aria-modal=true]')
        ? 'dialog'
        : el.closest('[class*=toast i],[class*=snackbar i],[class*=notification i],[class*=flash i]')
          ? 'toast'
          : el.closest('[role=status],[aria-live=polite],output')
            ? 'status'
            : /(^|[\s_-])(field-?error|error-?message|form-?error|invalid-?feedback|help-?block-?error|error)([\s_-]|$)/i.test(cls)
              ? 'field-error'
              : /^H[1-3]$/.test(el.tagName)
                ? 'heading'
                : 'text';
    const describes = el.id ? fieldEls.find((f) => (f.getAttribute('aria-describedby') ?? '').split(/\s+/).includes(el!.id)) : undefined;
    const box = el.closest('label,fieldset,[class*=field i],[class*=form-group i],[class*=input i]');
    const near = describes ?? (box ? fieldEls.find((f) => box.contains(f)) : undefined);
    blocks.push({
      text,
      kind,
      errorStyled: reddish(st.color) || /(^|[\s_-])(error|danger|invalid|alert-danger|is-invalid)([\s_-]|$)/i.test(cls),
      successStyled: greenish(st.color) || /(^|[\s_-])(success|alert-success|is-valid|confirmed)([\s_-]|$)/i.test(cls),
      field: near ? labelOf(near).name.slice(0, 80) : undefined,
    });
  }

  const BUSY = '[aria-busy=true],[role=progressbar],progress,[class*=spinner i],[class*=loading i],[class*=skeleton i],[class*=loader i]';
  const busy = Array.from(document.querySelectorAll(BUSY))
    .filter(visible)
    .map((el) => `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''}${clean(el.textContent) ? ` "${clean(el.textContent).slice(0, 40)}"` : ''}`)
    .slice(0, 10);
  const buttons = Array.from(document.querySelectorAll('button,input[type=submit],input[type=button],[role=button]')).filter(visible) as HTMLButtonElement[];
  for (const b of buttons) {
    const t = clean(b.innerText || b.value);
    if (/^(loading|submitting|sending|saving|processing|please wait|signing (in|up)|subscribing)\b/i.test(t)) busy.push(`button "${t.slice(0, 40)}"`);
  }

  // Small integers inside header/nav links and buttons, or in badge-like elements: basket counts and the like.
  const counters: Counter[] = [];
  for (const host of Array.from(document.querySelectorAll('header a, header button, nav a, nav button, [class*=badge i], [class*=count i]')).filter(visible)) {
    const holder = host.closest('a,button') ?? host;
    const text = clean((holder as HTMLElement).innerText);
    const m = /(?:^|\D)(\d{1,3})(?:\D|$)/.exec(text);
    if (!m) continue;
    const label = clean(text.replace(m[1]!, ' ')).replace(/[()[\]]/g, '').trim() || clean(holder.getAttribute('aria-label')) || 'counter';
    if (!counters.some((c) => c.label === label)) counters.push({ label: label.slice(0, 60), value: Number(m[1]) });
  }

  // Item quantities: number fields, or a bare integer between two buttons (− 2 +).
  const itemName = (el: Element) => {
    const box = el.closest('tr,li,article,[class*=item i],[class*=line i],[class*=row i],[class*=card i]');
    if (!box) return '';
    const h = box.querySelector('h2,h3,h4,a[href],[class*=name i],[class*=title i]');
    return clean(h?.textContent ?? '').slice(0, 80);
  };
  const quantities: Quantity[] = [];
  let unreadableQuantities = 0;
  for (const f of fieldEls) {
    const input = f as HTMLInputElement;
    if (input.type === 'number' || /qty|quantity/i.test(`${input.name} ${input.id} ${f.getAttribute('aria-label') ?? ''}`)) {
      const v = Number(input.value);
      if (Number.isFinite(v) && input.value.trim() !== '') quantities.push({ item: itemName(f) || labelOf(f).name, value: v, dirty: input.value !== input.defaultValue });
      else unreadableQuantities += 1;
    }
  }
  for (const el of Array.from(document.querySelectorAll('span,output,div,strong,b,p')).filter((e) => !e.children.length && /^\d{1,3}$/.test(clean(e.textContent)))) {
    const sib = [el.previousElementSibling, el.nextElementSibling];
    if (sib.every((s) => s && (s.tagName === 'BUTTON' || s.getAttribute('role') === 'button')) && visible(el)) {
      quantities.push({ item: itemName(el), value: Number(clean(el.textContent)) });
    }
  }

  const active = document.activeElement;
  const focused = active && active !== document.body ? `${active.tagName.toLowerCase()} "${clean(active.getAttribute('aria-label') || (active as HTMLElement).innerText || (active as HTMLInputElement).placeholder || active.id).slice(0, 60)}"` : undefined;

  return {
    url: location.href,
    title: document.title,
    headings: Array.from(document.querySelectorAll('h1,h2,h3')).filter(visible).map((h) => clean(h.textContent)).slice(0, 30),
    blocks,
    fields,
    forms: Array.from(document.querySelectorAll('form')).filter(visible).length,
    dialogs: Array.from(document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]')).filter(visible).map((d) => clean(d.textContent).slice(0, 150)),
    busy: [...new Set(busy)],
    counters,
    quantities: quantities.slice(0, 40),
    unreadableQuantities,
    focused,
    disabledButtons: buttons.filter((b) => b.disabled || b.getAttribute('aria-disabled') === 'true').map((b) => clean(b.innerText || b.value).slice(0, 60)),
  };
}

/* ------------------------------------------------------------------ */
/* Pure analysis                                                       */
/* ------------------------------------------------------------------ */

/**
 * Language that signals a refusal. Generic UI vocabulary only. Note that much
 * of it ("must", "at least") also appears in hints shown *before* anything is
 * submitted, which is why only newly appearing text counts as evidence.
 */
const ERROR_WORDS =
  /\b(errors?|invalid|incorrect|required|must|cannot|can't|could not|couldn't|unable|failed|failure|not (?:valid|allowed|accepted|recogni[sz]ed|available|match(?:ing)?|meet)|does(?: not|n't) (?:match|meet|exist)|too (?:short|long|weak|many|few|large|small)|at least|at most|no more than|please (?:enter|provide|fill|select|choose|correct|check|use|try)|enter (?:a |an |your )?valid|missing|wrong|denied|rejected|declined|already (?:taken|exists|registered|in use)|expired|exceed(?:s|ed)?|out of stock|try again|problem|oops|went wrong)\b/i;
const SUCCESS_WORDS =
  /\b(thank you|thanks|success(?:ful(?:ly)?)?|confirmed|confirmation|completed?|created|registered|welcome|saved|sent|submitted|subscribed|added to|updated|placed|received|order (?:number|reference|no\.?|#)|you(?:'re| are) (?:in|all set|signed up|subscribed|logged in|signed in)|signed in|logged in)\b/i;

export function toneOf(block: Pick<TextBlock, 'text' | 'errorStyled' | 'successStyled'>): Tone {
  // Addresses are not words: "x.invalid" or "/errors/" in a URL says nothing about tone.
  const words = block.text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ')
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/gi, ' ').replace(/\/\S+/g, ' ');
  const err = ERROR_WORDS.test(words);
  const ok = SUCCESS_WORDS.test(words);
  if (err && !ok) return 'error';
  if (ok && !err) return 'success';
  if (block.errorStyled && !block.successStyled) return 'error';
  if (block.successStyled && !block.errorStyled) return 'success';
  return 'neutral';
}

/** Messages are short; a long block of body copy is not a notification. */
export function messageLike(b: TextBlock): boolean {
  if (b.kind !== 'text' && b.kind !== 'heading') return true;
  if (b.errorStyled || b.successStyled || b.field) return b.text.length <= 300;
  return b.text.length <= 160;
}

export interface FieldChange {
  key: string;
  name: string;
  before: string;
  after: string;
}

export interface StateDelta {
  urlChanged: boolean;
  pathChanged: boolean;
  appeared: TextBlock[];
  disappeared: TextBlock[];
  fieldChanges: FieldChange[];
  fieldsAdded: string[];
  fieldsRemoved: string[];
  newlyInvalid: FieldState[];
  dialogsOpened: string[];
  dialogsClosed: string[];
  busyBefore: string[];
  busyAfter: string[];
  counterChanges: Array<{ label: string; before: number; after: number }>;
  quantityChanges: Array<{ item: string; before: number; after: number }>;
  focusChanged: boolean;
  /** Nothing a user could perceive changed. */
  unchanged: boolean;
}

const blockKey = (b: TextBlock) => `${b.kind}|${b.text}`;

export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + (u.hash.startsWith('#/') ? u.hash.split('?')[0]! : '');
  } catch {
    return url;
  }
}

export function diffStates(before: PageState, after: PageState): StateDelta {
  const had = new Set(before.blocks.map(blockKey));
  const has = new Set(after.blocks.map(blockKey));
  const fb = new Map(before.fields.map((f) => [f.key, f]));
  const fa = new Map(after.fields.map((f) => [f.key, f]));
  const fieldChanges: FieldChange[] = [];
  for (const [k, f] of fa) {
    const old = fb.get(k);
    if (old && old.value !== f.value) fieldChanges.push({ key: k, name: f.name, before: old.value, after: f.value });
  }
  const cb = new Map(before.counters.map((c) => [c.label, c.value]));
  const counterChanges = after.counters.filter((c) => cb.has(c.label) && cb.get(c.label) !== c.value).map((c) => ({ label: c.label, before: cb.get(c.label)!, after: c.value }));
  const qb = new Map(before.quantities.filter((q) => q.item).map((q) => [q.item, q.value]));
  const quantityChanges = after.quantities.filter((q) => q.item && qb.has(q.item) && qb.get(q.item) !== q.value).map((q) => ({ item: q.item, before: qb.get(q.item)!, after: q.value }));
  const delta: StateDelta = {
    urlChanged: before.url !== after.url,
    pathChanged: pathOf(before.url) !== pathOf(after.url),
    appeared: after.blocks.filter((b) => !had.has(blockKey(b))),
    disappeared: before.blocks.filter((b) => !has.has(blockKey(b))),
    fieldChanges,
    fieldsAdded: [...fa.keys()].filter((k) => !fb.has(k)),
    fieldsRemoved: [...fb.keys()].filter((k) => !fa.has(k)),
    newlyInvalid: after.fields.filter((f) => (f.userInvalid || f.ariaInvalid) && !(fb.get(f.key)?.userInvalid || fb.get(f.key)?.ariaInvalid)),
    dialogsOpened: after.dialogs.filter((d) => !before.dialogs.includes(d)),
    dialogsClosed: before.dialogs.filter((d) => !after.dialogs.includes(d)),
    busyBefore: before.busy,
    busyAfter: after.busy,
    counterChanges,
    quantityChanges,
    focusChanged: before.focused !== after.focused,
    unchanged: false,
  };
  delta.unchanged =
    !delta.urlChanged &&
    !delta.appeared.length &&
    !delta.disappeared.length &&
    !fieldChanges.length &&
    !delta.fieldsAdded.length &&
    !delta.fieldsRemoved.length &&
    !delta.dialogsOpened.length &&
    !delta.dialogsClosed.length &&
    !counterChanges.length &&
    !quantityChanges.length;
  return delta;
}

/** A short fingerprint of what a user sees; equal fingerprints mean no progress. */
export function stateFingerprint(s: PageState): string {
  const text = s.blocks.map((b) => b.text).join('|');
  const fields = s.fields.map((f) => `${f.key}=${f.value}`).join('|');
  let h = 0;
  for (const ch of `${pathOf(s.url)}#${text}#${fields}#${s.dialogs.join('|')}`) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}
