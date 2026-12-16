import { describe, expect, it } from 'vitest';
import { InvariantEngine, intentOf, type Interaction } from '../../src/agent/oracles/invariants.ts';
import { block, field, state } from '../support/states.ts';

/**
 * Generic behaviour invariants: each rule gets a faulty case that must be
 * reported and a correct case (or a legitimate look-alike) that must not.
 */

const cart = 'http://127.0.0.1:9/cart';
const click = (name: string, extra: Partial<NonNullable<Interaction['target']>> = {}): Interaction => ({ kind: 'click', target: { name, role: 'button', ...extra } });
const rules = (found: Array<{ signature: string }>) => found.map((s) => s.signature.split('|')[0]);

describe('intent of an interaction', () => {
  it('classifies generic control names', () => {
    expect(intentOf(click('+'))).toBe('increment');
    expect(intentOf(click('Decrease quantity'))).toBe('decrement');
    expect(intentOf(click('Add to basket'))).toBe('add');
    expect(intentOf(click('Remove'))).toBe('remove');
    expect(intentOf(click('Place order'))).toBe('submit');
    expect(intentOf({ kind: 'press', key: 'Enter' })).toBe('submit');
    expect(intentOf({ kind: 'back' })).toBe('navigate-back');
  });
});

describe('quantity controls', () => {
  const q = (value: number, dirty = false) => state({ url: cart, quantities: [{ item: 'Blue cup', value, dirty }] });

  it('reports an increment that moves the wrong way or by the wrong amount', () => {
    const e = new InvariantEngine();
    expect(rules(e.afterAction(click('+', { item: 'Blue cup' }), q(2), q(1)))).toContain('quantity-step');
    const e2 = new InvariantEngine();
    const found = e2.afterAction(click('+', { item: 'Blue cup' }), q(2), q(4));
    expect(found[0]).toMatchObject({ category: 'state-change', expected: 'Quantity 2 → 3', actual: 'Quantity 2 → 4' });
  });

  it('accepts a correct step, and a decrement that stops at one', () => {
    expect(new InvariantEngine().afterAction(click('+', { item: 'Blue cup' }), q(2), q(3))).toEqual([]);
    expect(new InvariantEngine().afterAction(click('-', { item: 'Blue cup' }), q(1), q(1))).toEqual([]);
  });

  it('reports a control that changes another item too', () => {
    const before = state({ url: cart, quantities: [{ item: 'Blue cup', value: 1 }, { item: 'Red pen', value: 1 }] });
    const after = state({ url: cart, quantities: [{ item: 'Blue cup', value: 2 }, { item: 'Red pen', value: 2 }] });
    expect(rules(new InvariantEngine().afterAction(click('+', { item: 'Blue cup' }), before, after))).toContain('unrelated-quantity');
  });
});

describe('add to basket and counters', () => {
  const page = (count: number) => state({ url: 'http://127.0.0.1:9/shop', counters: [{ label: 'Basket', value: count }], blocks: [block(`Basket (${count})`)] });

  it('reports one add raising the counter by two', () => {
    expect(rules(new InvariantEngine().afterAction(click('Add to basket'), page(0), page(2)))).toContain('add-count');
  });

  it('expects two for a double click and one for a single click', () => {
    expect(new InvariantEngine().afterAction({ ...click('Add to basket'), kind: 'double-click' }, page(0), page(2))).toEqual([]);
    expect(new InvariantEngine().afterAction(click('Add to basket'), page(0), page(1))).toEqual([]);
  });

  it('reports an add that gives no visible response at all', () => {
    expect(rules(new InvariantEngine().afterAction(click('Add to basket'), page(1), page(1)))).toContain('no-feedback');
  });
});

describe('data retention', () => {
  it('reports a value emptied by an unrelated control on the same page', () => {
    const before = state({ fields: [field('notes', 'Leave at the door')] });
    const after = state({ fields: [field('notes', '')] });
    expect(rules(new InvariantEngine().afterAction(click('Show more'), before, after))).toContain('value-lost');
  });

  it('does not report fields that start empty after following a link to another address', () => {
    const before = state({ url: 'http://127.0.0.1:9/list?q=cup', fields: [field('q', 'cup')] });
    const after = state({ url: 'http://127.0.0.1:9/list', fields: [field('q', '')] });
    expect(new InvariantEngine().afterAction({ kind: 'click', target: { name: 'All products', role: 'link', href: '/list' } }, before, after)).toEqual([]);
  });

  it('reports silent truncation of typed text, but not a limit the page discloses', () => {
    const typed = 'A'.repeat(30);
    const cut = state({ fields: [field('name', 'A'.repeat(20), { maxLength: 20 })] });
    expect(rules(new InvariantEngine().afterAction({ kind: 'fill', target: { name: 'name', role: 'textbox' }, value: typed }, state({ fields: [field('name')] }), cut))).toContain('truncated');
    const told = state({ fields: [field('name', 'A'.repeat(20), { maxLength: 20, describedBy: 'Maximum 20 characters' })] });
    const found = new InvariantEngine().afterAction({ kind: 'fill', target: { name: 'name', role: 'textbox' }, value: typed }, state({ fields: [field('name')] }), told);
    expect(found.every((s) => s.category === 'usability' || s.strength !== 'strong')).toBe(true);
  });

  it('does not call submitting an edited value "no feedback" when the page now shows it as its own', () => {
    const before = state({ url: cart, fields: [field('qty', '4', { dirty: true })] });
    const after = state({ url: cart, fields: [field('qty', '4', { dirty: false })] });
    expect(new InvariantEngine().afterAction(click('Update'), before, after)).toEqual([]);
  });
});

describe('loading and consistency', () => {
  it('reports a busy indicator that outlives the limit', () => {
    const e = new InvariantEngine({ loadingLimitMs: 5000 });
    const found = e.afterAction(click('Send'), state(), state({ busy: ['Sending…'] }), 5000);
    expect(rules(found)).toContain('loading-stuck');
  });

  it('reports a basket counter that disagrees with the lines, unless a quantity is being edited', () => {
    const page = (dirty: boolean) =>
      state({
        url: cart,
        headings: ['Your basket'],
        counters: [{ label: 'Basket', value: 7 }],
        quantities: [{ item: 'Blue cup', value: 2, dirty }, { item: 'Red pen', value: 1 }],
      });
    expect(rules(new InvariantEngine().observe(page(false)))).toContain('counter-lines');
    expect(new InvariantEngine().observe(page(true))).toEqual([]);
    expect(new InvariantEngine().observe({ ...page(false), unreadableQuantities: 1 })).toEqual([]);
  });

  it('reports each distinct problem once', () => {
    const e = new InvariantEngine();
    const before = state({ fields: [field('notes', 'x')] });
    const after = state({ fields: [field('notes', '')] });
    e.afterAction(click('Show more'), before, after);
    expect(e.afterAction(click('Show more'), before, after)).toEqual([]);
    expect(e.found).toHaveLength(1);
  });
});
