import { describe, expect, it } from 'vitest';
import { categorize, parseRequirements } from '../../src/agent/requirements.ts';
import { AgentActionSchema, RunConfigSchema } from '../../src/shared/schemas.ts';
import { demoRequirements } from '../support/fixtures.ts';

describe('requirement parsing', () => {
  it('keeps explicit stable IDs and categorizes the demo requirements', () => {
    const reqs = parseRequirements(demoRequirements());
    expect(reqs.map((r) => r.id)).toEqual([
      'REQ-AUTH-01', 'REQ-AUTH-02', 'REQ-SEARCH-01', 'REQ-SEARCH-02', 'REQ-CART-01', 'REQ-CART-02',
      'REQ-CART-03', 'REQ-CHK-01', 'REQ-CHK-02', 'REQ-CHK-03', 'REQ-UI-01', 'REQ-RESP-01',
    ]);
    expect(reqs.find((r) => r.id === 'REQ-CHK-03')?.category).toBe('checkout');
    expect(reqs.find((r) => r.id === 'REQ-RESP-01')?.category).toBe('responsive');
  });

  it('assigns deterministic sequential IDs to free text and parses Gherkin', () => {
    const text = 'Users can reset their password by email.\n\nThe footer links to the privacy policy page.';
    const a = parseRequirements(text, 'Feature: x\n  Scenario: Guest cannot open the cart\n  Scenario Outline: Coupon codes');
    const b = parseRequirements(text, 'Feature: x\n  Scenario: Guest cannot open the cart\n  Scenario Outline: Coupon codes');
    expect(a.map((r) => r.id)).toEqual(['REQ-001', 'REQ-002', 'GHK-01', 'GHK-02']);
    expect(a).toEqual(b);
  });

  it('ignores duplicates, headings and short noise lines', () => {
    const reqs = parseRequirements('# Heading\nok\nREQ-A-1: first\nREQ-A-1: duplicate');
    expect(reqs).toHaveLength(1);
    expect(reqs[0]!.text).toBe('first');
  });

  it('categorizes by wording', () => {
    expect(categorize('Login with a wrong password fails')).toBe('auth');
    expect(categorize('Search filters by name')).toBe('search');
    expect(categorize('No horizontal scroll on mobile')).toBe('responsive');
  });
});

describe('schemas', () => {
  it('applies conservative defaults: 20 steps, $0 budget, deterministic provider', () => {
    const c = RunConfigSchema.parse({ targetUrl: 'http://127.0.0.1:4310/', requirements: 'REQ-X-1: something testable' });
    expect(c.maxSteps).toBe(20);
    expect(c.budgetUsd).toBe(0);
    expect(c.provider).toBe('deterministic');
  });

  it.each([
    [{ targetUrl: 'ftp://x', requirements: 'REQ-X-1: something testable' }],
    [{ targetUrl: 'javascript:alert(1)', requirements: 'REQ-X-1: something testable' }],
    [{ targetUrl: 'http://127.0.0.1:4310/', requirements: 'short' }],
    [{ targetUrl: 'http://127.0.0.1:4310/', requirements: 'REQ-X-1: something testable', budgetUsd: 16 }],
    [{ targetUrl: 'http://127.0.0.1:4310/', requirements: 'REQ-X-1: something testable', maxSteps: 0 }],
    [{ targetUrl: 'http://127.0.0.1:4310/', requirements: 'REQ-X-1: something testable', provider: 'gpt' }],
  ])('rejects invalid run configuration %#', (input) => {
    expect(RunConfigSchema.safeParse(input).success).toBe(false);
  });

  it('rejects actions outside the allowed tool surface', () => {
    expect(AgentActionSchema.safeParse({ type: 'shell', command: 'rm -rf /', rationale: 'x' }).success).toBe(false);
    expect(AgentActionSchema.safeParse({ type: 'press', key: 'F12', rationale: 'x' }).success).toBe(false);
    expect(AgentActionSchema.safeParse({ type: 'check', checkType: 'eval_js', requirementId: 'R', rationale: 'x' }).success).toBe(false);
  });
});
