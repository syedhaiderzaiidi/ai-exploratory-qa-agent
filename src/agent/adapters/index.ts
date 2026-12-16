import { saucedemo } from './saucedemo.ts';

/**
 * An application adapter tells the executor how to *read* a particular
 * application: it is declarative (selectors and timings only). It cannot add
 * actions, change policy or decide verdicts, and it holds no expectations about
 * what the application should do; those come from the run's requirements.
 */
export interface ApplicationAdapter {
  id: string;
  origins: string[];
  /** After a navigation or action, wait until the DOM has been still for this long (ms). */
  settleQuietMs?: number;
  /** Elements that act as page titles but are not h1-h3. */
  headingSelector?: string;
  /** Repeated product-like blocks: gives names and prices, and tells identical buttons apart. */
  item?: { container: string; name: string; price: string };
  /** Line items built from non-<table> markup, exposed to the oracles as a table. */
  lineItems?: { row: string; name: string; quantity: string; price: string; totals: string[] };
  /** Attribute used to name controls that have no accessible text. */
  nameAttribute?: string;
  /** Test accounts the application publishes itself: username -> role, safe to name in reports. */
  publishedAccounts?: Record<string, string>;
}

const ADAPTERS: ApplicationAdapter[] = [saucedemo];

export function adapterById(id: string): ApplicationAdapter | undefined {
  return ADAPTERS.find((a) => a.id === id);
}

export function adapterFor(origin: string): ApplicationAdapter | undefined {
  return ADAPTERS.find((a) => a.origins.includes(origin));
}
