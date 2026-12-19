import { percent, type Ratio } from '../../src/quality/ratio.ts';

/** What the dashboard prints where a figure was never recorded. A missing figure is never shown as zero. */
export const UNAVAILABLE = 'Unavailable';

export const pct = (v: Ratio | number | null | undefined, digits = 1): string => (v === undefined ? UNAVAILABLE : percent(v, digits));

export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return UNAVAILABLE;
  if (v === 0) return '$0.00';
  if (Math.abs(v) >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(Math.abs(v) < 0.01 ? 4 : 3)}`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return UNAVAILABLE;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  if (m < 90) return `${m} min ${Math.round(s % 60)} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export const int = (v: number | null | undefined): string => (v === null || v === undefined ? UNAVAILABLE : v.toLocaleString('en-GB'));

export function when(iso: string | null | undefined): string {
  if (!iso) return UNAVAILABLE;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return UNAVAILABLE;
  return d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export const shortId = (id: string): string => id.slice(0, 8);

/** `+3`, `−0.02`, or Unavailable when either side is missing. */
export function signed(v: number | null, digits = 2): string {
  if (v === null) return UNAVAILABLE;
  if (v === 0) return '0';
  const n = Number(v.toFixed(digits));
  return `${n > 0 ? '+' : '−'}${Math.abs(n)}`;
}
