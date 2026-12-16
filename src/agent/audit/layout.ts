/**
 * Layer 1 visual audit: deterministic, no model, no API cost.
 * `collectLayout` runs in the page; `evaluateLayout` and `compareViewports`
 * are pure and unit-tested. Only problems that can be measured reliably are
 * reported; anything unmeasurable (text on an image or gradient) is skipped.
 */

export interface RawImage {
  src: string;
  alt: string | null;
  decorative: boolean;
  complete: boolean;
  naturalWidth: number;
  naturalHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
  item: string;
}

export interface RawControl {
  name: string;
  tag: string;
  role: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shown: boolean;
  obscuredBy?: string;
  inNav: boolean;
  inlineInText: boolean;
}

export interface RawText {
  text: string;
  color: string;
  background: string | null;
  fontSizePx: number;
  bold: boolean;
}

export interface RawClip {
  text: string;
  hiddenPx: number;
  hasExpander: boolean;
}

export interface RawLayout {
  url: string;
  viewport: { width: number; height: number };
  overflowPx: number;
  overflowing: string[];
  images: RawImage[];
  controls: RawControl[];
  texts: RawText[];
  clipped: RawClip[];
  menuToggle: boolean;
}

export function collectLayout(): RawLayout {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const shownEl = (el: Element) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    // Visually hidden text (screen-reader only: 1px box or clipped away) is not on screen.
    const srOnly = (r.width <= 1 || r.height <= 1) || (st.position === 'absolute' && (/rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(st.clip) || st.clipPath === 'inset(50%)'));
    return r.width > 0 && r.height > 0 && !srOnly && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const describe = (el: Element) => {
    const name = clean(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('alt') || el.getAttribute('title') || (el as HTMLInputElement).placeholder || '');
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${name ? ` "${name.slice(0, 50)}"` : ''}`;
  };
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const overflowing = Array.from(document.body.querySelectorAll('*'))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed';
    })
    .filter((el, _i, all) => !all.some((o) => o !== el && el.contains(o)))
    .slice(0, 5)
    .map(describe);

  const itemOf = (el: Element) => clean(el.closest('article,li,[class*=card i],[class*=product i],[class*=item i]')?.querySelector('h2,h3,h4,[class*=name i],[class*=title i]')?.textContent ?? '').slice(0, 80);
  const images = Array.from(document.images)
    .filter((img) => shownEl(img) || img.complete === false)
    .slice(0, 80)
    .map((img) => ({
      src: img.currentSrc || img.src,
      alt: img.getAttribute('alt'),
      decorative: img.getAttribute('role') === 'presentation' || img.getAttribute('aria-hidden') === 'true' || img.getAttribute('alt') === '',
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      x: Math.round(img.getBoundingClientRect().left + window.scrollX),
      y: Math.round(img.getBoundingClientRect().top + window.scrollY),
      width: Math.round(img.getBoundingClientRect().width),
      height: Math.round(img.getBoundingClientRect().height),
      item: itemOf(img),
    }));

  const controlEls = Array.from(document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[tabindex]:not([tabindex="-1"])')).slice(0, 200);
  const controls = controlEls.map((el) => {
    const r = el.getBoundingClientRect();
    const shown = shownEl(el);
    let obscuredBy: string | undefined;
    if (shown && r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= vw) {
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && top !== el && !el.contains(top) && !top.contains(el) && !(top as HTMLElement).closest?.('label')?.contains(el)) obscuredBy = describe(top);
    }
    const parent = el.parentElement;
    const inlineInText = el.tagName === 'A' && !!parent && /^(P|LI|TD|SPAN|DD)$/.test(parent.tagName) && clean(parent.textContent).length > clean(el.textContent).length + 20;
    return {
      name: describe(el),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') ?? (el.tagName === 'INPUT' ? `input:${(el as HTMLInputElement).type}` : el.tagName.toLowerCase()),
      x: Math.round(r.left + window.scrollX),
      y: Math.round(r.top + window.scrollY),
      width: Math.round(r.width),
      height: Math.round(r.height),
      shown,
      obscuredBy,
      inNav: !!el.closest('nav,header,[role=navigation],[class*=menu i]'),
      inlineInText,
    };
  });

  const bgOf = (el: Element | null): string | null => {
    for (let e = el; e; e = e.parentElement) {
      const st = getComputedStyle(e);
      if (st.backgroundImage && st.backgroundImage !== 'none') return null;
      if (Number(st.opacity) < 1) return null;
      const c = st.backgroundColor;
      if (c && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)|transparent/.test(c)) {
        const a = /rgba\([^)]*,\s*([\d.]+)\)/.exec(c);
        if (a && Number(a[1]) < 1) return null;
        return c;
      }
    }
    return 'rgb(255, 255, 255)';
  };
  const texts: RawText[] = [];
  const clipped: RawClip[] = [];
  const seen = new Set<Element>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && texts.length < 300; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !clean(n.textContent) || el.closest('script,style,noscript,option') || !shownEl(el)) continue;
    seen.add(el);
    const st = getComputedStyle(el);
    if (st.textShadow && st.textShadow !== 'none') continue;
    texts.push({ text: clean(el.textContent).slice(0, 60), color: st.color, background: bgOf(el), fontSizePx: parseFloat(st.fontSize), bold: Number(st.fontWeight) >= 700 });
  }
  for (const el of Array.from(document.body.querySelectorAll('p,div,span,li,dd,h1,h2,h3,h4,td,a,button,label'))) {
    if (!shownEl(el) || !clean(el.textContent)) continue;
    const st = getComputedStyle(el);
    const clips = st.overflow.includes('hidden') || st.overflow.includes('clip') || st.textOverflow === 'ellipsis' || (st as unknown as Record<string, string>).webkitLineClamp !== 'none';
    if (!clips) continue;
    const h = el.scrollHeight - el.clientHeight;
    const w = el.scrollWidth - el.clientWidth;
    if (h <= 2 && w <= 2) continue;
    if (el.querySelector('img,svg,video,canvas')) continue;
    const scope = el.parentElement ?? el;
    const hasExpander = Array.from(scope.querySelectorAll('button,a,[role=button],summary')).some((b) => /\b(more|expand|show|read|full|all)\b/i.test(clean((b as HTMLElement).innerText) + ' ' + (b.getAttribute('aria-label') ?? '')) || b.hasAttribute('aria-expanded'));
    clipped.push({ text: clean(el.textContent).slice(0, 80), hiddenPx: Math.max(h, w), hasExpander });
    if (clipped.length >= 20) break;
  }
  const menuToggle = controls.some((c) => c.shown && /menu|☰|navigation|hamburger/i.test(c.name)) || !!document.querySelector('[aria-expanded][aria-controls]');
  return {
    url: location.href,
    viewport: { width: vw, height: window.innerHeight },
    overflowPx: Math.max(0, document.documentElement.scrollWidth - vw),
    overflowing,
    images,
    controls,
    texts,
    clipped,
    menuToggle,
  };
}

/* ------------------------------------------------------------------ */

export type IssueKind = 'visual' | 'responsive' | 'accessibility' | 'usability';

export interface LayoutIssue {
  rule: string;
  kind: IssueKind;
  /** 'violation' rests on a measurable standard; 'concern' is advisory. */
  level: 'violation' | 'concern';
  severity: 'critical' | 'major' | 'minor' | 'trivial';
  element: string;
  detail: string;
  wcag?: string;
}

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const rgbOf = (c: string) => (/rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c) ?? []).slice(1).map(Number) as [number, number, number];

export function luminance(c: string): number | null {
  const v = rgbOf(c);
  if (v.length !== 3) return null;
  return 0.2126 * channel(v[0]) + 0.7152 * channel(v[1]) + 0.0722 * channel(v[2]);
}

export function contrastRatio(fg: string, bg: string): number | null {
  const a = luminance(fg);
  const b = luminance(bg);
  if (a === null || b === null) return null;
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export function evaluateLayout(raw: RawLayout): LayoutIssue[] {
  const out: LayoutIssue[] = [];
  const mobile = raw.viewport.width < 768;
  const vp = `${raw.viewport.width}px`;
  if (raw.overflowPx > 1) {
    out.push({ rule: 'horizontal-overflow', kind: 'responsive', level: 'violation', severity: mobile ? 'major' : 'minor', element: raw.overflowing.join(', ') || 'page', detail: `The page scrolls sideways by ${raw.overflowPx}px at ${vp}`, wcag: '1.4.10' });
  }
  for (const img of raw.images) {
    if (img.complete && img.naturalWidth === 0 && img.src) out.push({ rule: 'broken-image', kind: 'visual', level: 'violation', severity: 'major', element: img.item || shortSrc(img.src), detail: `Image failed to load: ${shortSrc(img.src)}` });
    else if (!img.src) out.push({ rule: 'missing-image', kind: 'visual', level: 'violation', severity: 'minor', element: img.item || 'image', detail: 'Image has no source' });
    if (img.alt === null && !img.decorative) out.push({ rule: 'image-alt', kind: 'accessibility', level: 'violation', severity: 'major', element: img.item || shortSrc(img.src), detail: 'Image has no alt attribute', wcag: '1.1.1' });
    if (img.naturalWidth > 0 && img.width > 0) {
      const ratioShown = img.width / Math.max(1, img.height);
      const ratioNatural = img.naturalWidth / Math.max(1, img.naturalHeight);
      if (Math.abs(ratioShown - ratioNatural) / ratioNatural > 0.25) out.push({ rule: 'image-distorted', kind: 'visual', level: 'concern', severity: 'minor', element: img.item || shortSrc(img.src), detail: `Shown at ${img.width}×${img.height}, natural ${img.naturalWidth}×${img.naturalHeight}` });
    }
  }
  // Different items, one picture.
  const bySrc = new Map<string, Set<string>>();
  for (const img of raw.images.filter((i) => i.item && i.src)) bySrc.set(img.src, (bySrc.get(img.src) ?? new Set()).add(img.item));
  for (const [src, items] of bySrc) {
    if (items.size > 1) out.push({ rule: 'shared-image', kind: 'visual', level: 'concern', severity: 'minor', element: [...items].slice(0, 4).join(', '), detail: `${items.size} different items use the same picture ${shortSrc(src)}` });
  }
  for (const c of raw.controls.filter((x) => x.shown)) {
    if (c.obscuredBy) out.push({ rule: 'obscured-control', kind: 'visual', level: 'violation', severity: 'major', element: c.name, detail: `Covered by ${c.obscuredBy}` });
    // Inline links in prose and browser-drawn checkboxes are exempt (WCAG 2.5.8 exceptions).
    if (c.inlineInText || /^input:(checkbox|radio)$/.test(c.role)) continue;
    if ((c.width < 24 || c.height < 24) && !spacedEnough(c, raw.controls)) out.push({ rule: 'target-size', kind: 'accessibility', level: 'violation', severity: 'minor', element: c.name, detail: `Target is ${c.width}×${c.height}px; at least 24×24 is required`, wcag: '2.5.8' });
    else if (mobile && (c.width < 44 || c.height < 44)) out.push({ rule: 'touch-target', kind: 'usability', level: 'concern', severity: 'trivial', element: c.name, detail: `Touch target ${c.width}×${c.height}px at ${vp}; 44×44 is recommended` });
  }
  for (const pair of overlaps(raw.controls.filter((x) => x.shown))) out.push({ rule: 'overlapping-controls', kind: 'visual', level: 'violation', severity: 'major', element: `${pair[0]} / ${pair[1]}`, detail: 'Two controls overlap' });
  for (const t of raw.texts) {
    if (!t.background) continue;
    const ratio = contrastRatio(t.color, t.background);
    if (ratio === null) continue;
    const large = t.fontSizePx >= 24 || (t.bold && t.fontSizePx >= 18.66);
    const need = large ? 3 : 4.5;
    if (ratio < need) out.push({ rule: 'color-contrast', kind: 'accessibility', level: 'violation', severity: ratio < need - 1.5 ? 'major' : 'minor', element: `"${t.text}"`, detail: `Contrast ${ratio}:1, needs ${need}:1 (${t.color} on ${t.background})`, wcag: '1.4.3' });
  }
  for (const c of raw.clipped) {
    if (c.hasExpander) continue;
    out.push({ rule: 'clipped-text', kind: 'visual', level: 'violation', severity: 'minor', element: `"${c.text}"`, detail: `${c.hiddenPx}px of text is cut off with no way to read the rest` });
  }
  return dedupeIssues(out);
}

/**
 * WCAG 2.5.8 spacing exception: an undersized target passes when a 24 px circle
 * centred on it does not intersect another target (or another such circle).
 */
export function spacedEnough(c: Pick<RawControl, 'x' | 'y' | 'width' | 'height'>, all: Array<Pick<RawControl, 'x' | 'y' | 'width' | 'height' | 'shown'>>): boolean {
  const cx = c.x + c.width / 2;
  const cy = c.y + c.height / 2;
  for (const o of all) {
    if (o === c || !o.shown || (o.x === c.x && o.y === c.y && o.width === c.width && o.height === c.height)) continue;
    const small = o.width < 24 || o.height < 24;
    if (small) {
      const ox = o.x + o.width / 2;
      const oy = o.y + o.height / 2;
      if (Math.hypot(ox - cx, oy - cy) < 24) return false;
    } else {
      const dx = Math.max(o.x - cx, 0, cx - (o.x + o.width));
      const dy = Math.max(o.y - cy, 0, cy - (o.y + o.height));
      if (Math.hypot(dx, dy) < 12) return false;
    }
  }
  return true;
}

function overlaps(cs: RawControl[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const list = cs.slice(0, 150);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (w <= 0 || h <= 0) continue;
      const small = Math.min(a.width * a.height, b.width * b.height);
      const contained = w * h >= small * 0.98;
      if (!contained && w * h > small * 0.3) out.push([a.name, b.name]);
      if (out.length >= 10) return out;
    }
  }
  return out;
}

/** Controls a desktop user has that a mobile user cannot see. */
export function compareViewports(wide: RawLayout, narrow: RawLayout): LayoutIssue[] {
  const key = (c: RawControl) => c.name;
  const narrowShown = new Set(narrow.controls.filter((c) => c.shown).map(key));
  const narrowAll = new Set(narrow.controls.map(key));
  // The two measurements may come from different moments on the same address (another search,
  // other basket contents). A control that is simply absent counts only when the page otherwise
  // holds the same controls; one that is present but hidden always counts.
  const wideAll = new Set(wide.controls.map(key));
  const shared = [...wideAll].filter((n) => narrowAll.has(n)).length;
  const sameContent = wideAll.size > 0 && shared / new Set([...wideAll, ...narrowAll]).size >= 0.9;
  const missing = wide.controls.filter((c) => c.shown && !narrowShown.has(key(c)) && !/^a "?$/.test(c.name) && (narrowAll.has(key(c)) || sameContent));
  const out: LayoutIssue[] = [];
  for (const c of missing) {
    // Navigation hidden behind a menu button is a normal mobile pattern.
    if (c.inNav && narrow.menuToggle) continue;
    out.push({
      rule: 'control-hidden-on-narrow',
      kind: 'responsive',
      level: c.inNav ? 'concern' : 'violation',
      severity: c.inNav ? 'major' : 'major',
      element: c.name,
      detail: `Visible at ${wide.viewport.width}px but not at ${narrow.viewport.width}px${c.inNav ? ' and there is no menu button' : ''}`,
    });
  }
  return out.slice(0, 15);
}

export function dedupeIssues<T extends { rule: string; element: string }>(xs: T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = `${x.rule}|${x.element}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function shortSrc(src: string): string {
  try {
    const u = new URL(src);
    return u.pathname.split('/').pop() || u.pathname;
  } catch {
    return src.slice(0, 60);
  }
}
