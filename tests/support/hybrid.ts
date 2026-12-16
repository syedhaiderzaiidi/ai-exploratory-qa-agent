import { deriveCriteria, imageCriterion } from '../../src/agent/hybrid/criteria.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import { LimitsSchema, type Criterion, type TestResult } from '../../src/shared/hybrid.ts';

/** Builders for comparable test results. */

export const REQUIREMENTS = [
  'REQ-CART-01: A shopper can add products to the cart and remove them again.',
  'REQ-CART-02: The cart total equals the sum of all line subtotals.',
  'REQ-CHK-01: Checkout requires first name, last name and postal code.',
].join('\n');

export const requirements = parseRequirements(REQUIREMENTS);
export const criteria: Criterion[] = [...deriveCriteria(requirements), imageCriterion()];
export const limits = (overrides: object = {}) => LimitsSchema.parse(overrides);

let n = 0;

export function result(source: TestResult['source'], criterionId: string, outcome: TestResult['outcome'], extra: Partial<TestResult> = {}): TestResult {
  const criterion = criteria.find((c) => c.id === criterionId);
  if (!criterion) throw new Error(`No criterion ${criterionId} in ${criteria.map((c) => c.id).join(', ')}`);
  const failed = outcome === 'fail';
  return {
    id: `${source}-${(n += 1)}`,
    source,
    executionId: source === 'ai' ? 'ai-execution' : 'det-execution',
    requirementId: criterion.requirementId,
    criterionId,
    feature: criterion.feature,
    outcome,
    path: 'listing',
    items: ['Mug'],
    failedItems: failed ? ['Mug'] : [],
    account: { alias: 'buyer', role: 'Shopper' },
    origin: 'http://127.0.0.1:4310',
    appVersion: 'unknown',
    testData: '',
    preconditions: ['Signed in as "buyer" (Shopper)'],
    expected: 'It works',
    actual: failed ? 'Nothing changed' : 'It worked',
    assertion: 'test',
    weaknesses: [],
    failure: failed ? 'no-effect' : undefined,
    steps: ['Open the shop', 'Click the control'],
    reproduced: failed ? true : null,
    evidence: [],
    console: [],
    network: [],
    at: '2026-10-01T10:00:00.000Z',
    checkId: source === 'deterministic' ? criterion.feature : undefined,
    ...extra,
  };
}
