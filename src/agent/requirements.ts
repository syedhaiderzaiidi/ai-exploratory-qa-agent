import type { Requirement } from '../shared/schemas.ts';

const ID_LINE = /^\s*(?:[-*]\s*)?([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)\s*[:.)-]\s*(.+)$/;

export function categorize(text: string): Requirement['category'] {
  const t = text.toLowerCase();
  if (/(log ?in|password|credential|sign ?in|authenticat)/.test(t)) return 'auth';
  if (/search|filter/.test(t)) return 'search';
  if (/checkout|order|email|postal|address/.test(t)) return 'checkout';
  if (/cart|quantit|subtotal|total/.test(t)) return 'cart';
  if (/mobile|viewport|responsive|horizontal scroll/.test(t)) return 'responsive';
  if (/console|network|error message|load/.test(t)) return 'ui';
  if (/navigat|link|menu|page/.test(t)) return 'navigation';
  return 'general';
}

/**
 * Turn free-form requirement text (and optional Gherkin) into requirements with
 * stable IDs. Explicit IDs ("REQ-CART-01: ...") are preserved; other non-empty
 * lines get sequential IDs so the same input always yields the same IDs.
 */
export function parseRequirements(text: string, gherkin?: string): Requirement[] {
  const out: Requirement[] = [];
  const seen = new Set<string>();
  let auto = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('```')) continue;
    const m = ID_LINE.exec(line);
    let id: string;
    let body: string;
    if (m) {
      id = m[1]!;
      body = m[2]!.trim();
    } else {
      if (line.length < 12) continue;
      auto += 1;
      id = `REQ-${String(auto).padStart(3, '0')}`;
      body = line.replace(/^[-*]\s*/, '');
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, text: body, category: categorize(body) });
  }
  if (gherkin) {
    let n = 0;
    for (const raw of gherkin.split(/\r?\n/)) {
      const m = /^\s*Scenario(?: Outline)?:\s*(.+)$/.exec(raw);
      if (!m) continue;
      n += 1;
      const id = `GHK-${String(n).padStart(2, '0')}`;
      out.push({ id, text: m[1]!.trim(), category: categorize(m[1]!) });
    }
  }
  return out;
}
