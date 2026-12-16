import { describe, expect, it } from 'vitest';
import { evaluateCheck, newMemory, parseMoney, remember } from '../../src/agent/validator.ts';
import type { AgentAction, CheckType, ObservedTable } from '../../src/shared/schemas.ts';
import { el, observation } from '../support/fixtures.ts';

const check = (checkType: CheckType, params: { query?: string; text?: string } = {}): Extract<AgentAction, { type: 'check' }> => ({
  type: 'check',
  checkType,
  requirementId: 'REQ-T-1',
  params,
  rationale: 'test',
});

const cart = (rows: string[][], total: string): ObservedTable => ({
  headers: ['Product', 'Unit price', 'Quantity', 'Subtotal', 'Actions'],
  rows,
  footer: [['Total', total, '']],
});

describe('money parsing', () => {
  it.each([
    ['$49.99', 4999],
    ['Order total: $1,249.50', 124950],
    ['-$3.00', -300],
    ['12.5', null],
    ['none', null],
  ])('%s -> %s', (input, expected) => expect(parseMoney(input)).toBe(expected));
});

describe('cart oracles', () => {
  it('passes consistent arithmetic', () => {
    const obs = observation({ tables: [cart([['Mug', '$12.50', '2', '$25.00', 'Remove'], ['Lamp', '$34.75', '1', '$34.75', 'Remove']], '$59.75')] });
    expect(evaluateCheck(check('line_subtotals_consistent'), obs, newMemory(), 1).status).toBe('pass');
    expect(evaluateCheck(check('total_equals_sum'), obs, newMemory(), 1).status).toBe('pass');
  });

  it('fails a wrong line subtotal with a precise message', () => {
    const obs = observation({ tables: [cart([['Mug', '$12.50', '10', '$112.50', 'Remove']], '$112.50')] });
    const r = evaluateCheck(check('line_subtotals_consistent'), obs, newMemory(), 1);
    expect(r.status).toBe('fail');
    expect(r.actual).toContain('expected $125.00');
  });

  it('fails a total that drops a line', () => {
    const obs = observation({ tables: [cart([['Mug', '$12.50', '1', '$12.50', ''], ['Lamp', '$34.75', '1', '$34.75', '']], '$12.50')] });
    expect(evaluateCheck(check('total_equals_sum'), obs, newMemory(), 1).status).toBe('fail');
  });

  it('reports error (blocked), not pass, when the table cannot be read', () => {
    expect(evaluateCheck(check('line_subtotals_consistent'), observation(), newMemory(), 1).status).toBe('error');
    const unreadable = observation({ tables: [cart([['Mug', '$12.50', 'p1', '$12.50', '']], '$12.50')] });
    expect(evaluateCheck(check('line_subtotals_consistent'), unreadable, newMemory(), 1).status).toBe('error');
  });
});

describe('search oracle uses the run memory, not the provider', () => {
  const catalog = ['Ceramic Mug', 'Desk Lamp', 'Travel Mug'];
  const mem = newMemory();
  remember(mem, observation({ listItems: catalog, elements: [el('e1', 'textbox', 'Search products', { value: '' })] }));

  it('records an unfiltered listing', () => expect(mem.catalogNames).toEqual(catalog));

  it('passes case-insensitive matches and fails missing ones', () => {
    const ok = observation({ url: 'http://x/catalog?q=MUG', listItems: ['Ceramic Mug', 'Travel Mug'] });
    expect(evaluateCheck(check('search_results_match', { query: 'MUG' }), ok, mem, 2).status).toBe('pass');
    const bad = observation({ url: 'http://x/catalog?q=MUG', listItems: [] });
    expect(evaluateCheck(check('search_results_match', { query: 'MUG' }), bad, mem, 2).status).toBe('fail');
  });

  it('is blocked when no catalog was observed', () => {
    expect(evaluateCheck(check('search_results_match', { query: 'x' }), observation(), newMemory(), 1).status).toBe('error');
  });

  it('does not overwrite the catalog with a filtered listing', () => {
    const m = newMemory();
    remember(m, observation({ listItems: catalog }));
    remember(m, observation({ url: 'http://x/catalog?q=lamp', listItems: ['Desk Lamp'] }));
    expect(m.catalogNames).toEqual(catalog);
  });
});

describe('form, health, layout and order oracles', () => {
  it('submission_rejected needs a visible error and no success page', () => {
    expect(evaluateCheck(check('submission_rejected'), observation({ alerts: ['Email is required.'] }), newMemory(), 1).status).toBe('pass');
    expect(evaluateCheck(check('submission_rejected'), observation({ headings: ['Order confirmed'] }), newMemory(), 1).status).toBe('fail');
  });

  it('console and network checks use everything recorded so far', () => {
    const m = newMemory();
    remember(m, observation({ newConsoleErrors: ['Uncaught TypeError: x'] }));
    expect(evaluateCheck(check('no_console_errors'), observation(), m, 3).status).toBe('fail');
    expect(evaluateCheck(check('no_failed_requests'), observation(), m, 3).status).toBe('pass');
  });

  it('detects horizontal overflow', () => {
    expect(evaluateCheck(check('no_horizontal_overflow'), observation({ horizontalOverflowPx: 40, viewport: { width: 375, height: 812 } }), newMemory(), 1).status).toBe('fail');
  });

  it('compares order total with the last cart total', () => {
    const m = newMemory();
    remember(m, observation({ tables: [cart([['Mug', '$12.50', '1', '$12.50', '']], '$12.50')] }));
    expect(evaluateCheck(check('order_total_matches_cart'), observation({ textExcerpt: 'Order total: $12.50' }), m, 4).status).toBe('pass');
    expect(evaluateCheck(check('order_total_matches_cart'), observation({ textExcerpt: 'Order total: $10.00' }), m, 4).status).toBe('fail');
  });

  it('text_visible sees what a form field shows, but not a search query or a cut-off value', () => {
    const run = (elements: ReturnType<typeof el>[], text: string) => evaluateCheck(check('text_visible', { text }), observation({ elements }), newMemory(), 1);
    const lastName = el('e1', 'textbox', 'Last name', { inputType: 'text', value: 'García-Fernández' });
    expect(run([lastName], 'garcía-fernández')).toMatchObject({ status: 'pass', actual: 'Text found in the "Last name" field' });
    expect(run([{ ...lastName, value: 'García-Fer' }], 'García-Fernández').status).toBe('fail');
    expect(run([el('e1', 'searchbox', 'Search coffees', { inputType: 'search', value: 'kenya' })], 'kenya').status).toBe('fail');
    expect(run([el('e1', 'textbox', 'Search by name', { inputType: 'text', value: 'kenya' })], 'kenya').status).toBe('fail');
    expect(run([el('e1', 'checkbox', 'Gift wrap', { inputType: 'checkbox', value: 'on' })], 'on').status).toBe('fail');
  });

  it('text and url checks need a parameter', () => {
    expect(evaluateCheck(check('text_visible'), observation(), newMemory(), 1).status).toBe('error');
    expect(evaluateCheck(check('text_visible', { text: 'no products found' }), observation({ textExcerpt: 'No products found.' }), newMemory(), 1).status).toBe('pass');
    expect(evaluateCheck(check('url_contains', { text: '/cart' }), observation({ url: 'http://x/cart' }), newMemory(), 1).status).toBe('pass');
  });
});
