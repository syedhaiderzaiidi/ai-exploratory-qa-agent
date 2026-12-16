import { describe, expect, it } from 'vitest';
import { resolveAccount } from '../../src/agent/account.ts';
import { saucedemo } from '../../src/agent/adapters/saucedemo.ts';
import { readableStep, shortPaths } from '../../src/agent/repro.ts';
import type { AgentAction, StepRecord } from '../../src/shared/schemas.ts';
import { el, runConfig } from '../support/fixtures.ts';

const account = { alias: 'buyer-basic', role: 'Shopper' };
const base = 'https://shop.test/';
const config = (username: string, password: string, extra = {}) => runConfig(base, { credentials: { username, password }, ...extra });
const say = (action: Record<string, unknown>, target?: ReturnType<typeof el>) => readableStep({ action: action as AgentAction, target }, account, base);

describe('test account in reports', () => {
  it('names an account the application publishes, even if a different alias was typed', () => {
    const a = resolveAccount(config('problem_user', 'secret_sauce', { account: { alias: 'standard_user' } }), saucedemo);
    expect(a).toEqual({ alias: 'problem_user', role: 'Shopper (published test account)' });
  });

  it('keeps a private username and password out of the report', () => {
    for (const alias of ['jane@corp', 'jsmith admin', 'pw hunter2!']) {
      expect(resolveAccount(config('jsmith', 'hunter2!', { account: { alias, role: alias } }))).toEqual({ alias: 'test account (no alias given)', role: 'not specified' });
    }
    expect(resolveAccount(config('jsmith', 'hunter2!', { account: { alias: 'admin-1', role: 'Store admin' } }))).toEqual({ alias: 'admin-1', role: 'Store admin' });
    expect(resolveAccount(runConfig(base, { credentials: undefined })).alias).toBe('none (signed out)');
  });
});

describe('readable reproduction steps', () => {
  it('writes actions as instructions without printing anything typed into a password field', () => {
    const user = el('e1', 'textbox', 'Username');
    const pass = el('e2', 'textbox', 'Password', { inputType: 'password' });
    expect(say({ type: 'fill', value: '{{username}}' }, user)).toBe('Type the username of test account "buyer-basic" into the "Username" field');
    expect(say({ type: 'fill', value: '{{password}}' }, pass)).toBe('Type the password of test account "buyer-basic" into the "Password" field');
    expect(say({ type: 'fill', value: 'literal-value' }, pass)).toBe('Type a deliberately wrong password into the "Password" field');
    expect(say({ type: 'fill', value: 'za' }, el('e3', 'combobox', 'Sort products', { tag: 'select', options: ['za: Name (Z to A)'] }))).toBe('Choose "Name (Z to A)" from the "Sort products" list');
    expect(say({ type: 'click' }, el('e4', 'button', 'Add to cart (Blue Mug)'))).toBe('Click "Add to cart" for the item "Blue Mug"');
    expect(say({ type: 'check', checkType: 'list_order', params: { text: 'price_asc' } })).toBe('Verify: the products are listed by price, low to high');
  });

  it('offers shorter paths, shortest first, that all keep the sign-in', () => {
    const step = (index: number, scenarioId: string, type: string, extra: Record<string, unknown> = {}, urlAfter = '/a') =>
      ({ index, outcome: 'ok', urlBefore: '/a', urlAfter, action: { type, scenarioId, ...extra } }) as unknown as StepRecord;
    const steps = [
      step(0, 'S1', 'fill', { value: 'nobody' }),
      step(1, 'S1', 'fill', { value: '{{username}}' }),
      step(2, 'S1', 'fill', { value: '{{password}}' }),
      step(3, 'S1', 'click', {}, '/home'),
      step(4, 'S2', 'click'),
      step(5, 'S3', 'fill', { value: 'za' }),
      step(6, 'S3', 'check'),
    ];
    const paths = shortPaths(steps, steps[6]!).map((p) => p.map((s) => s.index));
    // Step 5 is the action under test, so no candidate may drop it.
    expect(paths[0]).toEqual([1, 2, 3, 5]);
    for (const p of paths) expect(p).toEqual(expect.arrayContaining([1, 2, 3, 5]));
  });
});
