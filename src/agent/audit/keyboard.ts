import type { Page } from '@playwright/test';
import type { A11yIssue } from './a11y.ts';

/**
 * Keyboard checks that do not depend on axe: walk the page with Tab, see whether
 * focus is visible at each stop, whether focus gets stuck, and whether controls a
 * mouse user can click are skipped. Pressing Tab never activates anything.
 */

export interface FocusStop {
  id: number;
  name: string;
  focusedStyle: string;
  /** The same element's style once focus has moved on. */
  restingStyle?: string;
}

export async function walkFocus(page: Page, maxStops = 40): Promise<FocusStop[]> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.querySelectorAll('[data-qa-kb]').forEach((e) => e.removeAttribute('data-qa-kb'));
  });
  const stops: FocusStop[] = [];
  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press('Tab');
    const now = await page.evaluate(
      (i) => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const styleOf = (e: Element) => {
          const s = getComputedStyle(e);
          return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.backgroundColor, s.color, s.textDecorationLine].join('|');
        };
        const prev = document.querySelector(`[data-qa-kb="${i - 1}"]`);
        const known = el.getAttribute('data-qa-kb');
        if (!known) el.setAttribute('data-qa-kb', String(i));
        const name = (el.getAttribute('aria-label') || el.innerText || (el as HTMLInputElement).placeholder || el.getAttribute('name') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 60);
        return { id: known ? Number(known) : i, name: `${el.tagName.toLowerCase()} "${name}"`, focusedStyle: styleOf(el), prevResting: prev && prev !== el ? styleOf(prev) : undefined, repeat: !!known };
      },
      i,
    );
    if (stops.length && now?.prevResting !== undefined) stops.at(-1)!.restingStyle = now.prevResting;
    if (!now) break;
    if (now.repeat) {
      stops.push({ id: now.id, name: now.name, focusedStyle: now.focusedStyle });
      break;
    }
    stops.push({ id: now.id, name: now.name, focusedStyle: now.focusedStyle });
  }
  return stops;
}

/** Interpret a focus walk. `focusable` counts controls that should be reachable. */
export function judgeFocus(stops: FocusStop[], focusable: number, url: string, viewport: string): A11yIssue[] {
  const out: A11yIssue[] = [];
  const invisible = stops.filter((s) => s.restingStyle !== undefined && s.restingStyle === s.focusedStyle);
  if (invisible.length) {
    out.push({
      rule: 'focus-not-visible',
      source: 'keyboard',
      impact: 'serious',
      help: 'Keyboard focus must be visible: the focused control looked exactly as it does without focus',
      wcag: ['2.4.7'],
      targets: invisible.slice(0, 5).map((s) => s.name),
      count: invisible.length,
      url,
      viewport,
    });
  }
  const last = stops.at(-1);
  const distinct = new Set(stops.map((s) => s.id)).size;
  if (last && stops.length > 1 && stops.slice(0, -1).some((s) => s.id === last.id) && last.id !== stops[0]!.id && distinct < focusable) {
    out.push({ rule: 'focus-trap', source: 'keyboard', impact: 'critical', help: 'Focus returns to an earlier control without reaching the rest of the page', wcag: ['2.1.2'], targets: [last.name], count: 1, url, viewport });
  }
  return out;
}

/** Things that respond to a mouse but are taken out of, or never put in, the Tab order. */
export async function unreachableControls(page: Page, url: string, viewport: string): Promise<A11yIssue[]> {
  const found = await page.evaluate(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
    };
    const name = (el: Element) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50)}"`;
    const removed = Array.from(document.querySelectorAll('a[href][tabindex="-1"],button[tabindex="-1"],[role=button][tabindex="-1"],[role=link][tabindex="-1"]'))
      .filter((el) => visible(el) && !(el as HTMLButtonElement).disabled && !el.closest('[aria-hidden=true],[inert]'))
      .map(name);
    const FOCUSABLE = 'a[href],button,input,select,textarea,summary,[tabindex]';
    const pointerOnly = Array.from(document.querySelectorAll('div,span,li,article,img,section'))
      .filter((el) => visible(el) && getComputedStyle(el).cursor === 'pointer' && !el.matches(FOCUSABLE) && !el.closest(FOCUSABLE) && !el.querySelector(FOCUSABLE) && (el.parentElement ? getComputedStyle(el.parentElement).cursor !== 'pointer' : true))
      .map(name);
    return { removed, pointerOnly };
  });
  const out: A11yIssue[] = [];
  if (found.removed.length) out.push({ rule: 'removed-from-tab-order', source: 'keyboard', impact: 'serious', help: 'Visible links and buttons have tabindex="-1", so keyboard users cannot reach them', wcag: ['2.1.1'], targets: found.removed.slice(0, 5), count: found.removed.length, url, viewport });
  if (found.pointerOnly.length) out.push({ rule: 'pointer-only-control', source: 'keyboard', impact: 'moderate', help: 'Elements styled as clickable cannot be focused with the keyboard', wcag: ['2.1.1'], targets: found.pointerOnly.slice(0, 5), count: found.pointerOnly.length, url, viewport });
  return out;
}

/** With a dialog open, focus should be inside it. */
export async function dialogFocus(page: Page, url: string, viewport: string): Promise<A11yIssue[]> {
  const r = await page.evaluate(() => {
    const d = Array.from(document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]')).find((x) => (x as HTMLElement).getBoundingClientRect().height > 0);
    if (!d) return null;
    return { inside: d.contains(document.activeElement), name: (d.getAttribute('aria-label') || d.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60), labelled: !!(d.getAttribute('aria-label') || d.getAttribute('aria-labelledby')) };
  });
  if (!r) return [];
  const out: A11yIssue[] = [];
  if (!r.inside) out.push({ rule: 'dialog-focus', source: 'keyboard', impact: 'serious', help: 'When a dialog opens, focus should move into it', wcag: ['2.4.3'], targets: [r.name], count: 1, url, viewport });
  return out;
}
