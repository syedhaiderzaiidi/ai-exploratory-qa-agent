/**
 * Money in integer minor units (cents). Floating point is never used for a
 * monetary comparison. Parsing accepts the common written forms:
 *   $1,234.56   1.234,56 €   €14.00   14,00 €   -£3.50   EUR 7
 * A bare number without a currency sign or two decimals is not money.
 */

export interface Money {
  minor: number;
  currency: string;
}

const SIGNS: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR' };
const CODES = /\b(USD|EUR|GBP|JPY|INR|CAD|AUD|CHF)\b/;

// A minus sign counts only when it touches the amount ("Total - €5" is not negative).
// A trailing currency sign counts only after two decimals ("Qty 2 €5.00" is two and five euros, not "2 €").
const PATTERN = /(-|−)?(?:([$€£¥₹])\s?|\b(USD|EUR|GBP|JPY|INR|CAD|AUD|CHF)\s)?(\d{1,3}(?:[.,  ]\d{3})+|\d+)(?:([.,])(\d{2})(?!\d)(?:\s?([$€£¥₹]))?)?(?!\d)(?:\s?(USD|EUR|GBP|JPY|INR|CAD|AUD|CHF)\b)?/g;

export function parseAllMoney(text: string): Money[] {
  const out: Money[] = [];
  for (const m of text.matchAll(PATTERN)) {
    const [, neg, pre, preCode, whole, , dec, post, postCode] = m;
    const sign = pre ?? post;
    const code = preCode ?? postCode;
    // Without a currency marker only a two-decimal amount is treated as money.
    if (!sign && !code && dec === undefined) continue;
    const digits = whole!.replace(/[.,  ]/g, '');
    if (!/^\d+$/.test(digits)) continue;
    const minor = Number(digits) * 100 + (dec ? Number(dec) : 0);
    if (!Number.isSafeInteger(minor)) continue;
    out.push({ minor: neg ? -minor : minor, currency: sign ? SIGNS[sign]! : (code ?? '') });
  }
  return out;
}

export function parseMoneyMinor(text: string): Money | null {
  return parseAllMoney(text)[0] ?? null;
}

export function lastMoneyMinor(text: string): Money | null {
  return parseAllMoney(text).at(-1) ?? null;
}

export function formatMinor(minor: number, currency = ''): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const s = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  const sym = Object.entries(SIGNS).find(([, c]) => c === currency)?.[0];
  return `${sign}${sym ?? (currency ? `${currency} ` : '')}${s}`;
}

/** Exact line amount; quantity must be an integer. */
export function lineAmount(unitMinor: number, quantity: number): number {
  if (!Number.isInteger(quantity)) throw new RangeError('Quantity must be a whole number');
  return unitMinor * quantity;
}

/** Percentage of an amount, rounded half away from zero to the minor unit. */
export function percentOf(minor: number, percent: number): number {
  // Work in hundredths of a percent to keep the arithmetic in integers.
  const bp = Math.round(percent * 100);
  const raw = minor * bp;
  const q = Math.trunc(raw / 10_000);
  const r = Math.abs(raw % 10_000);
  return r * 2 >= 10_000 ? q + Math.sign(raw) : q;
}

export type SummaryRole = 'subtotal' | 'shipping' | 'tax' | 'discount' | 'total' | 'other';

export function roleOfLabel(label: string): SummaryRole {
  const l = label.toLowerCase();
  if (/\b(grand total|order total|total due|amount due|to pay|^total|total$)\b/.test(l) && !/sub/.test(l)) return 'total';
  if (/\b(sub ?total|items?( total)?|merchandise|basket|cart)\b/.test(l)) return 'subtotal';
  if (/\b(shipping|delivery|postage|freight)\b/.test(l)) return 'shipping';
  if (/\b(tax|vat|gst|duty)\b/.test(l)) return 'tax';
  if (/\b(discount|promo|coupon|voucher|savings?|reduction)\b/.test(l)) return 'discount';
  return 'other';
}

export interface SummaryLine {
  label: string;
  minor: number;
}

export interface MoneyIssue {
  rule: string;
  expected: string;
  actual: string;
}

/**
 * Internal consistency of an order summary: total = subtotal + shipping + tax − discount,
 * and subtotal = sum of lines when lines are given. A discount shown as a positive
 * number is subtracted; a negative one is added as written.
 */
export function checkSummary(lines: SummaryLine[], lineAmounts: number[] | null, currency = ''): MoneyIssue[] {
  const issues: MoneyIssue[] = [];
  const get = (role: SummaryRole) => lines.filter((l) => roleOfLabel(l.label) === role);
  const subtotal = get('subtotal')[0];
  const total = get('total').at(-1);
  const f = (m: number) => formatMinor(m, currency);
  if (lineAmounts && lineAmounts.length && subtotal) {
    const sum = lineAmounts.reduce((s, x) => s + x, 0);
    if (sum !== subtotal.minor) issues.push({ rule: 'subtotal = sum of lines', expected: f(sum), actual: `${subtotal.label} ${f(subtotal.minor)}` });
  }
  if (total) {
    const base = subtotal?.minor ?? (lineAmounts ? lineAmounts.reduce((s, x) => s + x, 0) : null);
    if (base !== null) {
      const add = [...get('shipping'), ...get('tax')].reduce((s, l) => s + l.minor, 0);
      const disc = get('discount').reduce((s, l) => s + (l.minor > 0 ? -l.minor : l.minor), 0);
      const expected = base + add + disc;
      if (expected !== total.minor) {
        const parts = [`${subtotal ? subtotal.label : 'lines'} ${f(base)}`, ...[...get('shipping'), ...get('tax'), ...get('discount')].map((l) => `${l.label} ${f(l.minor)}`)];
        issues.push({ rule: 'total = subtotal + shipping + tax − discount', expected: `${f(expected)} (${parts.join(', ')})`, actual: `${total.label} ${f(total.minor)}` });
      }
    }
  }
  return issues;
}

/** Same total seen on two pages (basket and checkout, say), when nothing should have changed it. */
export function crossPageTotal(earlier: { where: string; minor: number }, later: { where: string; minor: number; addsCharges: boolean }, currency = ''): MoneyIssue | null {
  if (later.addsCharges) return null;
  if (earlier.minor === later.minor) return null;
  return { rule: 'total is the same across pages', expected: `${formatMinor(earlier.minor, currency)} as on ${earlier.where}`, actual: `${formatMinor(later.minor, currency)} on ${later.where}` };
}

export const currencyOf = (text: string): string => parseMoneyMinor(text)?.currency ?? CODES.exec(text)?.[1] ?? '';
