import { describe, expect, it } from 'vitest';
import { DeterministicProvider, pickSearchTerm, validValue } from '../../src/agent/providers/deterministic.ts';
import { parseRequirements } from '../../src/agent/requirements.ts';
import type { AgentAction, Observation, TestPlan } from '../../src/shared/schemas.ts';
import type { DecisionContext } from '../../src/agent/providers/types.ts';
import { el, observation } from '../support/fixtures.ts';

const signal = new AbortController().signal;

async function setup(reqText: string, credentials = true) {
  const p = new DeterministicProvider();
  const requirements = parseRequirements(reqText);
  const base = { requirements, targetOrigin: 'http://127.0.0.1:4310', credentialsAvailable: credentials, maxSteps: 50, checkResponsive: true };
  const plan = (await p.plan(base)).value;
  const decide = async (obs: Observation, plan2: TestPlan = plan): Promise<AgentAction> => {
    const ctx: DecisionContext = { ...base, plan: plan2, observation: obs, history: [], checks: [], stepIndex: 0, stepsRemaining: 50 };
    return (await p.decide(ctx, signal)).value;
  };
  return { plan, decide };
}

const loginPage = observation({
  url: 'http://127.0.0.1:4310/login',
  elements: [el('e1', 'textbox', 'Username'), el('e2', 'textbox', 'Password', { inputType: 'password' }), el('e3', 'button', 'Log in')],
});

describe('deterministic harness planning', () => {
  it('derives a risk-ordered plan from requirement wording without touching the browser', async () => {
    const { plan } = await setup('REQ-AUTH-02: Invalid credentials are rejected.\nREQ-SEARCH-01: Search shows matching products, ignoring letter case.');
    expect(plan.items.map((i) => i.title)).toEqual(['Reject invalid credentials', 'Search returns exactly the matching products', 'Search ignores letter case']);
    expect(plan.items[0]!.risk).toBe('high');
  });

  it('marks requirements it has no strategy for as blocked instead of guessing', async () => {
    const { plan, decide } = await setup('REQ-X-1: The annual report PDF uses the corporate font.');
    expect(plan.items[0]!.title).toMatch(/No deterministic strategy/);
    expect(await decide(observation())).toMatchObject({ type: 'skip', requirementId: 'REQ-X-1' });
  });
});

describe('deterministic harness adapts to observations', () => {
  it('uses credential placeholders, never real secrets', async () => {
    const { decide } = await setup('REQ-AUTH-01: Valid username and password log the user in.');
    expect(await decide(loginPage)).toMatchObject({ type: 'fill', ref: 'e1', value: '{{username}}' });
    expect(await decide(loginPage)).toMatchObject({ type: 'fill', ref: 'e2', value: '{{password}}' });
  });

  it('records a blocked test when login with the provided account fails', async () => {
    const { decide } = await setup('REQ-AUTH-01: Valid username and password log the user in.');
    await decide(loginPage);
    await decide(loginPage);
    await decide(loginPage); // click
    const after = await decide({ ...loginPage, alerts: ['Invalid username or password.'] });
    expect(after).toMatchObject({ type: 'skip' });
    expect((after as Extract<AgentAction, { type: 'skip' }>).reason).toMatch(/Login with the provided account failed/);
  });

  it('skips authenticated flows when no credentials were supplied', async () => {
    const { decide } = await setup('REQ-SEARCH-01: Search shows matching products.', false);
    expect(await decide(loginPage)).toMatchObject({ type: 'skip' });
  });

  it('chooses its search term from the products it actually observes', async () => {
    const catalogFor = (names: string[]) =>
      observation({ listItems: names, elements: [el('e1', 'link', 'Log out'), el('e2', 'textbox', 'Search products', { value: '' }), el('e3', 'button', 'Search')] });
    const a = await setup('REQ-SEARCH-01: Search shows matching products.');
    const b = await setup('REQ-SEARCH-01: Search shows matching products.');
    expect(await a.decide(catalogFor(['Ceramic Mug', 'Travel Mug', 'Desk Lamp']))).toMatchObject({ type: 'fill', value: 'Mug' });
    expect(await b.decide(catalogFor(['Red Kettle', 'Blue Kettle', 'Toaster']))).toMatchObject({ type: 'fill', value: 'Kettle' });
  });

  it('adds products when it arrives at an empty cart', async () => {
    const { decide } = await setup('REQ-CART-01: Each line subtotal equals unit price multiplied by quantity.');
    const emptyCart = observation({ url: 'http://x/cart', elements: [el('e1', 'link', 'Catalog'), el('e2', 'link', 'Cart (0)'), el('e3', 'link', 'Log out')] });
    expect(await decide(emptyCart)).toMatchObject({ type: 'click', ref: 'e2' });
    expect(await decide(emptyCart)).toMatchObject({ type: 'click', ref: 'e1' });
  });
});

describe('helpers', () => {
  it('pickSearchTerm prefers shared words', () => {
    expect(pickSearchTerm(['Trail Backpack', 'Ceramic Mug', 'Travel Mug'])).toBe('Mug');
    expect(pickSearchTerm(['Solo Item'])).toBe('Solo');
    expect(pickSearchTerm([])).toBeUndefined();
  });
  it('validValue generates plausible field data', () => {
    expect(validValue('Email')).toMatch(/@/);
    expect(validValue('Postal code')).toBe('12345');
    expect(validValue('Full name')).toBe('Ada Tester');
  });
});
