/**
 * Seeded defect switches for the demo store.
 *
 * These identifiers are fixture internals. They are read only by the demo store
 * and the evaluator. They must never be passed to the agent, its providers or
 * the dashboard run configuration.
 */
export const DEFECT_IDS = [
  'cart-total-drops-line',
  'bulk-quantity-subtotal',
  'search-case-sensitive',
  'checkout-accepts-invalid-email',
  'checkout-postal-optional',
  'quantity-bounds-unchecked',
  'cart-script-error',
] as const;

export type DefectId = (typeof DEFECT_IDS)[number];

export function parseDefects(raw: string | undefined): Set<DefectId> {
  const set = new Set<DefectId>();
  if (!raw) return set;
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (part === 'all') {
      DEFECT_IDS.forEach((d) => set.add(d));
      continue;
    }
    if (!(DEFECT_IDS as readonly string[]).includes(part)) {
      throw new Error(`Unknown defect switch: ${part}`);
    }
    set.add(part as DefectId);
  }
  return set;
}
