import type { CheckType } from '../shared/schemas.ts';
import type { DefectId } from '../demo-store/defects.ts';

/**
 * Evaluator-only ground truth. Never imported by src/agent or src/server
 * (enforced by tests/unit/architecture.test.ts).
 *
 * A confirmed finding matches a seeded defect when its requirement ID is one of
 * `requirementIds` AND its check type is one of `checkTypes`.
 */
export interface SeededDefect {
  id: DefectId;
  description: string;
  requirementIds: string[];
  checkTypes: CheckType[];
}

export const GROUND_TRUTH: readonly SeededDefect[] = [
  {
    id: 'cart-total-drops-line',
    description: 'Cart total omits the last line when the cart has two or more lines.',
    requirementIds: ['REQ-CART-02'],
    checkTypes: ['total_equals_sum'],
  },
  {
    id: 'bulk-quantity-subtotal',
    description: 'Line subtotal bills one unit fewer when quantity is 3 or more.',
    requirementIds: ['REQ-CART-01'],
    checkTypes: ['line_subtotals_consistent'],
  },
  {
    id: 'search-case-sensitive',
    description: 'Search matches names case-sensitively.',
    requirementIds: ['REQ-SEARCH-01'],
    checkTypes: ['search_results_match'],
  },
  {
    id: 'checkout-accepts-invalid-email',
    description: 'Checkout accepts a malformed email address.',
    requirementIds: ['REQ-CHK-02'],
    checkTypes: ['submission_rejected'],
  },
  {
    id: 'checkout-postal-optional',
    description: 'Checkout does not require the postal code.',
    requirementIds: ['REQ-CHK-01'],
    checkTypes: ['submission_rejected'],
  },
  {
    id: 'quantity-bounds-unchecked',
    description: 'Quantities outside 1–10 (e.g. 0 or 11) are accepted.',
    requirementIds: ['REQ-CART-03'],
    checkTypes: ['submission_rejected'],
  },
  {
    id: 'cart-script-error',
    description: 'The cart page throws an uncaught script error.',
    requirementIds: ['REQ-UI-01'],
    checkTypes: ['no_console_errors'],
  },
];
