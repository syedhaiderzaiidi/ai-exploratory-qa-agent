import { describe, expect, it } from 'vitest';
import { assessSubmission } from '../../src/agent/oracles/outcome.ts';
import { checkSummary, crossPageTotal, formatMinor, lineAmount, parseAllMoney, parseMoneyMinor, percentOf, roleOfLabel } from '../../src/agent/oracles/money.ts';
import { diffStates, pathOf, stateFingerprint, toneOf } from '../../src/agent/oracles/state.ts';
import { block, field, formPage, state } from '../support/states.ts';

/**
 * Version-2 outcome validation: a verdict needs positive evidence, and the
 * absence of an error is never taken as success.
 */

const tone = (text: string) => toneOf({ text, errorStyled: false, successStyled: false });

describe('message tone', () => {
  it('reads common refusal and success wording', () => {
    expect(tone('Please enter a valid email address')).toBe('error');
    expect(tone('Enter a valid postcode.')).toBe('error');
    expect(tone('Password must be at least 8 characters')).toBe('error');
    expect(tone('Thank you, your message was sent')).toBe('success');
    expect(tone('Your order has been placed')).toBe('success');
    expect(tone('Opening hours')).toBe('neutral');
  });

  it('ignores words that are part of an address, not of the sentence', () => {
    expect(tone('See https://example.invalid/errors/list for details')).toBe('neutral');
    expect(tone('Mail us at errors@example.test')).toBe('neutral');
    expect(tone('That email address is invalid')).toBe('error');
  });

  it('falls back to styling only when the words are neutral', () => {
    expect(toneOf({ text: 'Check this field', errorStyled: true, successStyled: false })).toBe('error');
    expect(toneOf({ text: 'Thank you', errorStyled: true, successStyled: false })).toBe('success');
  });
});

describe('state diff', () => {
  it('reports appeared messages, field changes, counters and focus', () => {
    const before = state({ fields: [field('name', 'Ann')], counters: [{ label: 'Basket', value: 1 }], blocks: [block('Welcome')] });
    const after = state({ fields: [field('name', '')], counters: [{ label: 'Basket', value: 2 }], blocks: [block('Welcome'), block('Saved', 'status')], focused: 'name' });
    const d = diffStates(before, after);
    expect(d.appeared.map((b) => b.text)).toEqual(['Saved']);
    expect(d.fieldChanges).toMatchObject([{ key: 'name', before: 'Ann', after: '' }]);
    expect(d.counterChanges).toMatchObject([{ label: 'Basket', before: 1, after: 2 }]);
    expect(d.unchanged).toBe(false);
    expect(diffStates(before, before).unchanged).toBe(true);
  });

  it('treats a hash route as part of the path and fingerprints identical pages identically', () => {
    expect(pathOf('http://h/app#/cart?x=1')).toBe('/app#/cart');
    expect(pathOf('http://h/catalog?q=mug')).toBe('/catalog');
    expect(stateFingerprint(formPage())).toBe(stateFingerprint(formPage()));
    expect(stateFingerprint(formPage())).not.toBe(stateFingerprint(formPage({ fields: [field('email', 'x')] })));
  });
});

describe('submission outcome oracle', () => {
  it('recognises a refusal shown as a plain banner without any ARIA role', () => {
    const after = formPage({ blocks: [block('Contact us', 'heading'), block('Sorry, that email address is not valid.', 'text', { errorStyled: true })] });
    const o = assessSubmission(formPage(), after);
    expect(o.verdict).toBe('rejected');
    expect(o.summary).toMatch(/^Refused:/);
  });

  it('does not call a submission accepted just because no error appeared', () => {
    const o = assessSubmission(formPage(), formPage());
    expect(o.verdict).toBe('inconclusive');
    expect(o.summary).toMatch(/Nothing visible changed|No recognisable/);
  });

  it('treats a typed quantity the page has applied as acceptance, and one it reverted as no evidence', () => {
    const before = state({ quantities: [{ item: 'Mug', value: 12, dirty: true }], counters: [{ label: 'Cart', value: 1 }] });
    const applied = assessSubmission(before, state({ quantities: [{ item: 'Mug', value: 12 }], counters: [{ label: 'Cart', value: 12 }] }));
    expect(applied.verdict).toBe('accepted');
    expect(applied.summary).toContain('applied quantity 12');
    const reverted = assessSubmission(before, state({ quantities: [{ item: 'Mug', value: 1 }], counters: [{ label: 'Cart', value: 1 }] }));
    expect(reverted.verdict).not.toBe('accepted');
  });

  it('reports a spinner that is still running as pending, not accepted', () => {
    const o = assessSubmission(formPage(), formPage({ busy: ['Sending…'] }));
    expect(o.verdict).toBe('pending');
  });

  it('accepts on positive evidence: a confirmation message, or leaving a form that is then gone', () => {
    expect(assessSubmission(formPage(), formPage({ blocks: [block('Thanks, we received your message', 'status')] })).verdict).toBe('accepted');
    const moved = state({ url: 'http://127.0.0.1:9/done', headings: ['Done'], blocks: [block('Done', 'heading')] });
    expect(assessSubmission(formPage(), moved).verdict).toBe('accepted');
  });

  it('is inconclusive when the evidence contradicts itself', () => {
    const after = formPage({ blocks: [block('Message sent', 'status'), block('Error: could not save', 'alert')] });
    const o = assessSubmission(formPage(), after);
    expect(o.verdict).toBe('inconclusive');
    expect(o.contradictions.length).toBe(2);
    expect(o.summary).toMatch(/^Contradictory:/);
  });

  it('treats page content with error words on the next page as content, not as a refusal', () => {
    const next = state({ url: 'http://127.0.0.1:9/catalog', headings: ['Catalog'], blocks: [block('Catalog', 'heading'), block('Durable mug. Note: items with missing parts cannot be returned.')] });
    expect(assessSubmission(formPage({ url: 'http://127.0.0.1:9/login' }), next).verdict).toBe('accepted');
  });

  it('counts a new neutral alert in place as (weak) refusal evidence', () => {
    const o = assessSubmission(formPage(), formPage({ blocks: [block('Contact us', 'heading'), block('Check the highlighted field', 'alert')] }));
    expect(o.verdict).toBe('rejected');
  });

  it('marks fields flagged by the page as a refusal', () => {
    const after = formPage({ fields: [field('email', 'someone@', { type: 'email', ariaInvalid: true })] });
    expect(assessSubmission(formPage(), after).verdict).toBe('rejected');
  });

  it('lets acceptance outrank browser-only validation, and says so', () => {
    const after = state({ url: 'http://127.0.0.1:9/done', blocks: [block('Thank you', 'heading')], fields: [field('email', 'x', { userInvalid: true, validationMessage: 'Please include an @' })] });
    const before = formPage({ fields: [field('email', 'x', { userInvalid: true, validationMessage: 'Please include an @' })] });
    const o = assessSubmission(before, after);
    expect(o.verdict).toBe('accepted');
  });
});

describe('money in minor units', () => {
  it('parses symbols, codes, separators and negatives without floating point', () => {
    expect(parseMoneyMinor('$1,234.56')).toEqual({ minor: 123456, currency: 'USD' });
    expect(parseMoneyMinor('€1.234,56')).toEqual({ minor: 123456, currency: 'EUR' });
    expect(parseMoneyMinor('-£5.00')).toEqual({ minor: -500, currency: 'GBP' });
    expect(parseAllMoney('Total - €5.00').map((m) => m.minor)).toEqual([500]);
    expect(lineAmount(1999, 3)).toBe(5997);
    expect(() => lineAmount(1999, 1.5)).toThrow(RangeError);
    expect(formatMinor(5997, 'USD')).toContain('59.97');
  });

  it('rounds percentages half away from zero at the minor unit', () => {
    expect(percentOf(1999, 10)).toBe(200); // 199.9
    expect(percentOf(1005, 10)).toBe(101); // 100.5 → 101
    expect(percentOf(-1005, 10)).toBe(-101);
    // 0.1 + 0.2 style drift cannot occur: 3 × $0.10 is exactly 30 minor units.
    expect(lineAmount(10, 3)).toBe(30);
  });

  it('checks an order summary and the total across pages', () => {
    expect(roleOfLabel('Grand total')).toBe('total');
    expect(roleOfLabel('Subtotal')).toBe('subtotal');
    expect(roleOfLabel('Delivery')).toBe('shipping');
    const ok = [{ label: 'Subtotal', minor: 5000 }, { label: 'Delivery', minor: 499 }, { label: 'Discount', minor: 500 }, { label: 'Total', minor: 4999 }];
    expect(checkSummary(ok, [2000, 3000])).toEqual([]);
    const wrong = [{ label: 'Subtotal', minor: 5000 }, { label: 'Delivery', minor: 499 }, { label: 'Total', minor: 5000 }];
    expect(checkSummary(wrong, [2000, 3000])).toMatchObject([{ rule: 'total = subtotal + shipping + tax − discount' }]);
    expect(checkSummary([{ label: 'Subtotal', minor: 4000 }], [2000, 3000])).toMatchObject([{ rule: 'subtotal = sum of lines' }]);
    expect(crossPageTotal({ where: '/basket', minor: 5000 }, { where: '/checkout', minor: 5100, addsCharges: false })).not.toBeNull();
    expect(crossPageTotal({ where: '/basket', minor: 5000 }, { where: '/checkout', minor: 5100, addsCharges: true })).toBeNull();
  });
});
