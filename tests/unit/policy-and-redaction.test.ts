import { describe, expect, it } from 'vitest';
import { PolicyError, TargetPolicy, authorizedTargetsFromEnv, reviewAction } from '../../src/agent/policy.ts';
import { REDACTED, Redactor, substituteCredentials } from '../../src/agent/redact.ts';
import { el } from '../support/fixtures.ts';

const scope = { pathPrefixes: [], allowFormSubmission: true, checkResponsive: true };

describe('target authorization', () => {
  it('refuses targets the operator did not authorize', () => {
    expect(() => new TargetPolicy({ targetUrl: 'https://example.com/', scope }, ['http://127.0.0.1:4310'])).toThrow(PolicyError);
  });

  it('allows only same-origin requests and navigation', () => {
    const p = new TargetPolicy({ targetUrl: 'http://127.0.0.1:4310/login', scope }, ['http://127.0.0.1:4310']);
    expect(p.isRequestAllowed('http://127.0.0.1:4310/cart')).toBe(true);
    expect(p.isRequestAllowed('data:image/png;base64,AAA')).toBe(true);
    expect(p.isRequestAllowed('https://attacker.invalid/collect')).toBe(false);
    expect(p.isRequestAllowed('http://127.0.0.1:9999/')).toBe(false);
    expect(p.isRequestAllowed('http://localhost:4310/')).toBe(false);
    expect(p.isNavigationAllowed('/catalog')).toBe(true);
    expect(p.isNavigationAllowed('//attacker.invalid/x')).toBe(false);
    expect(p.isNavigationAllowed('javascript:alert(1)')).toBe(false);
  });

  it('enforces path scope', () => {
    const p = new TargetPolicy({ targetUrl: 'http://127.0.0.1:4310/catalog', scope: { ...scope, pathPrefixes: ['/catalog'] } }, ['http://127.0.0.1:4310']);
    expect(p.isNavigationAllowed('/catalog?q=mug')).toBe(true);
    expect(p.isNavigationAllowed('/checkout')).toBe(false);
  });

  it('reads authorized targets from the environment; SauceDemo is opt-in', () => {
    expect(authorizedTargetsFromEnv({})).toEqual(['http://127.0.0.1:4310', 'http://localhost:4310']);
    expect(authorizedTargetsFromEnv({ ALLOW_SAUCEDEMO: '1' })).toContain('https://www.saucedemo.com');
  });

  it('reviews actions: off-scope links, destructive controls and disabled submission', () => {
    const p = new TargetPolicy({ targetUrl: 'http://127.0.0.1:4310/', scope: { ...scope, allowFormSubmission: false } }, ['http://127.0.0.1:4310']);
    const offsite = el('e1', 'link', 'Partner', { href: 'https://attacker.invalid/' });
    expect(reviewAction({ type: 'click', ref: 'e1', rationale: '' }, offsite, p, true).allowed).toBe(false);
    expect(reviewAction({ type: 'navigate', url: 'https://attacker.invalid/', rationale: '' }, undefined, p, true).allowed).toBe(false);
    const del = el('e2', 'button', 'Delete account');
    expect(reviewAction({ type: 'click', ref: 'e2', rationale: '' }, del, p, false).allowed).toBe(false);
    expect(reviewAction({ type: 'click', ref: 'e9', rationale: '' }, undefined, p, true).reason).toMatch(/Unknown element/);
    const submit = el('e3', 'button', 'Place order');
    expect(reviewAction({ type: 'click', ref: 'e3', rationale: '' }, submit, p, true).reason).toMatch(/submission is disabled/);
    expect(reviewAction({ type: 'set_viewport', width: 10, height: 10, rationale: '' }, undefined, p, true).allowed).toBe(false);
  });
});

describe('credential redaction', () => {
  const r = new Redactor(['shopper', 'demo-pass-123']);

  it('masks configured secrets anywhere in text and nested values', () => {
    expect(r.text('user shopper typed demo-pass-123')).toBe(`user ${REDACTED} typed ${REDACTED}`);
    expect(r.value({ a: ['demo-pass-123'], b: { c: 'x shopper' }, n: 3 })).toEqual({ a: [REDACTED], b: { c: `x ${REDACTED}` }, n: 3 });
  });

  it('masks generic token shapes and sensitive query parameters', () => {
    expect(r.text('key sk-ant-abc123456789xyz')).toBe(`key ${REDACTED}`);
    expect(r.text('GET /x?password=hunter2&ok=1')).toBe(`GET /x?password=${REDACTED}&ok=1`);
    expect(r.text('Authorization: Bearer abcdefghijklmnop')).toContain(REDACTED);
  });

  it('substitutes placeholders only inside the executor', () => {
    expect(substituteCredentials('{{username}}/{{password}}', { username: 'u', password: 'p' })).toBe('u/p');
    expect(substituteCredentials('{{password}}')).toBe('{{password}}');
  });
});
