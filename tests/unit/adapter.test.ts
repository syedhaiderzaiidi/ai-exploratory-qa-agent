import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adapterFor } from '../../src/agent/adapters/index.ts';
import { DEFAULT_AUTHORIZED_TARGETS, SAUCEDEMO_ORIGIN } from '../../src/agent/policy.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import { evaluateCheck, newMemory } from '../../src/agent/validator.ts';
import type { AgentAction, CheckType, ObservedTable } from '../../src/shared/schemas.ts';
import { observation } from '../support/fixtures.ts';

const check = (checkType: CheckType, text?: string): Extract<AgentAction, { type: 'check' }> => ({ type: 'check', checkType, requirementId: 'REQ-T-1', params: { text }, rationale: 'test' });
const run = (checkType: CheckType, partial: Parameters<typeof observation>[0], text?: string) => evaluateCheck(check(checkType, text), observation(partial), newMemory(), 1).status;

describe('adapter selection', () => {
  it('applies only to its own origin; the demo store is read without one', () => {
    expect(adapterFor(SAUCEDEMO_ORIGIN)?.id).toBe('saucedemo');
    for (const origin of [...DEFAULT_AUTHORIZED_TARGETS, 'https://saucedemo.com.evil.test']) expect(adapterFor(origin)).toBeUndefined();
  });
});

describe('external requirements', () => {
  it('parse into unique IDs and give the agent no defect or test-step hints', () => {
    const doc = readFileSync(new URL('../../docs/saucedemo-requirements.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const text = /```text\n([\s\S]*?)```/.exec(doc)![1]!;
    const reqs = parseRequirements(text);
    expect(reqs).toHaveLength(13);
    expect(new Set(reqs.map((r) => r.id)).size).toBe(13);
    expect(text).not.toMatch(/problem_user|error_user|defect|bug|known/i);
  });
});

describe('ordering and absence oracles', () => {
  const listPrices = ['$9.99', '$15.99', '$15.99', '$49.99'];
  const listItems = ['D', 'C', 'B', 'A'];

  it('judges price and name order in both directions', () => {
    expect(run('list_order', { listItems, listPrices }, 'price_asc')).toBe('pass');
    expect(run('list_order', { listItems, listPrices }, 'price_desc')).toBe('fail');
    expect(run('list_order', { listItems, listPrices }, 'name_desc')).toBe('pass');
    expect(run('list_order', { listItems, listPrices }, 'name_asc')).toBe('fail');
  });

  it('is blocked, never failed, when the order cannot be judged', () => {
    expect(run('list_order', { listItems }, 'price_asc')).toBe('error');
    expect(run('list_order', { listItems: ['A'] }, 'name_asc')).toBe('error');
    expect(run('list_order', { listItems }, 'by-popularity')).toBe('error');
  });

  it('text_absent looks at page text and listed items', () => {
    expect(run('text_absent', { textExcerpt: 'Your cart' }, 'Beta Lamp')).toBe('pass');
    expect(run('text_absent', { listItems: ['Beta Lamp'] }, 'beta lamp')).toBe('fail');
    expect(run('text_absent', {}, undefined)).toBe('error');
  });
});

describe('totals without a subtotal column', () => {
  const summary = (total: string): ObservedTable => ({
    headers: ['Item', 'Price', 'Quantity'],
    rows: [['A', '$29.99', '1'], ['B', '$9.99', '2']],
    footer: [['Item total', '$49.97'], ['Tax', '$4.00'], ['Total', total]],
  });

  it('checks item total as price × quantity, and the grand total including tax', () => {
    expect(run('total_equals_sum', { tables: [summary('$53.97')] })).toBe('pass');
    expect(run('total_equals_sum', { tables: [summary('$49.97')] })).toBe('fail');
  });

  it('does not invent a line-subtotal verdict when no subtotal is shown', () => {
    expect(run('line_subtotals_consistent', { tables: [summary('$53.97')] })).toBe('error');
  });
});
