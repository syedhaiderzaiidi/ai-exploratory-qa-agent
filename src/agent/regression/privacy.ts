import type { Observation } from '../../shared/schemas.ts';
import { Redactor } from '../redact.ts';
import type { RegressionConfig } from './config.ts';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w-])(\+\d{1,3}[\s.-]?)?(\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g;
const AMOUNT = /(?:[$€£]|USD\s?|EUR\s?|GBP\s?)\s?\d[\d,]*(?:\.\d+)?\s?(?:[KMB](?![A-Za-z])|thousand|million|billion)?/gi;

export function privacyRedactor(privacy: RegressionConfig['privacy'], extraTerms: string[] = []): Redactor {
  const patterns = [
    ...(privacy.maskEmails ? [EMAIL] : []),
    ...(privacy.maskPhones ? [PHONE] : []),
    ...(privacy.maskAmounts ? [AMOUNT] : []),
    ...privacy.patterns.map((p) => new RegExp(p, 'g')),
  ];
  return new Redactor([...privacy.terms, ...extraTerms], patterns);
}

/** The observation as the model may see it. `hidden` holds texts found by the configured selectors. */
export function maskObservation(obs: Observation, privacy: RegressionConfig['privacy'], hidden: string[] = []): Observation {
  const wanted = privacy.columns.map((c) => c.toLowerCase());
  const columnValues: string[] = [];
  const tables = obs.tables.map((t) => {
    const indexes = t.headers.flatMap((h, i) => (wanted.some((w) => h.toLowerCase().includes(w)) ? [i] : []));
    if (!indexes.length) return t;
    const rows = t.rows.map((r) =>
      r.map((cell, i) => {
        if (!indexes.includes(i) || !cell) return cell;
        columnValues.push(cell);
        return '[HIDDEN]';
      }),
    );
    return { ...t, rows };
  });
  // Hidden values also appear in page text and row links, so they are removed everywhere.
  return privacyRedactor(privacy, [...hidden, ...columnValues]).value({ ...obs, tables });
}
