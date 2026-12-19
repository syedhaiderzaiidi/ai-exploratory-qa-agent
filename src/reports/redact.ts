import { Redactor } from '../agent/redact.ts';

/**
 * Last line of defence for every export. Stored data is already redacted when it
 * is written; this pass runs again over the finished report model so a secret
 * that reached a stored field some other way still never leaves in a download.
 */
export function redactReport<T>(report: T, secrets: Array<string | undefined> = []): T {
  return new Redactor(secrets).value(report);
}
