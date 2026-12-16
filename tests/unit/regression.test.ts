import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ledgerFromEnv } from '../../src/agent/budget.ts';
import { TargetPolicy } from '../../src/agent/policy.ts';
import { evaluate, fieldValue, newMemory, parseValue, type AssertionRequest, type View } from '../../src/agent/regression/assertions.ts';
import { RegressionConfigSchema } from '../../src/agent/regression/config.ts';
import { isGraphqlQuery, RegressionGuard, urlMatches } from '../../src/agent/regression/guard.ts';
import { maskObservation, privacyRedactor } from '../../src/agent/regression/privacy.ts';
import { parseSuite } from '../../src/agent/regression/suite.ts';
import { decideVerdict } from '../../src/agent/regression/verdict.ts';
import type { Observation } from '../../src/shared/schemas.ts';

const ORIGIN = 'https://app.example.com';
const config = (extra: Record<string, unknown> = {}) => RegressionConfigSchema.parse({ targetUrl: `${ORIGIN}/`, ...extra });

describe('suite parser', () => {
  const md = `# Suite\n\nScope text.\n\n## TC-001 — First\n\nCategory: Happy path\n\nPreconditions: None\n\nSteps: 1. Open.\n2. Look.\n\nExpected result: Shown.\n\n## TC-002 - Second\nSteps: Go.\nExpected result: Done.\n`;
  it('keeps IDs and every field, including multi-line steps', () => {
    const suite = parseSuite(md.replace(/\n/g, '\r\n'));
    expect(suite.preamble).toBe('Scope text.');
    expect(suite.cases.map((c) => c.id)).toEqual(['TC-001', 'TC-002']);
    expect(suite.cases[0]).toMatchObject({ title: 'First', category: 'Happy path', preconditions: 'None', steps: '1. Open.\n2. Look.', expected: 'Shown.' });
  });
  it('refuses duplicate IDs, missing fields and empty files', () => {
    expect(() => parseSuite(md + md)).toThrow(/Duplicate/);
    expect(() => parseSuite('## TC-009 — X\nSteps: a\n')).toThrow(/TC-009 needs/);
    expect(() => parseSuite('nothing')).toThrow(/No test cases/);
  });
});

describe('request and control guard', () => {
  const post = (url: string, body: string | null = null) => ({ method: 'POST', url: `${ORIGIN}${url}`, body });
  it('lets reads through and refuses every write by default', () => {
    const g = new RegressionGuard(config({ allowWrites: [{ case: 'TC-1', method: 'POST', url: '/api/x' }] }));
    g.caseId = 'TC-1';
    expect(g.review({ method: 'GET', url: `${ORIGIN}/api/x`, body: null })).toBeNull();
    expect(g.review(post('/api/x'))).toBe('read-only mode');
    expect(g.review({ method: 'GET', url: `${ORIGIN}/auth/logout`, body: null })).toContain('sign-out');
    g.halted = 'HTTP 429';
    expect(g.review({ method: 'GET', url: `${ORIGIN}/api/x`, body: null })).toContain('halted');
  });
  it('allows declared reads that use POST, refusing GraphQL mutations', () => {
    const g = new RegressionGuard(config({ allowRequests: [{ method: 'POST', url: '/graphql', graphqlQueriesOnly: true }] }));
    expect(g.review(post('/graphql?op=1', '{"query":"query Deals { deals { id } }"}'))).toBeNull();
    expect(g.review(post('/graphql', '{"query":"mutation { add }"}'))).toBe('read-only mode');
    expect(isGraphqlQuery('{"extensions":{"persistedQuery":{}}}')).toBe(false);
    expect(isGraphqlQuery('[{"query":"{ a }"},{"query":"mutation { b }"}]')).toBe(false);
  });
  it('matches URLs by origin and path, with wildcards', () => {
    expect(urlMatches('/api/pipeline*', `${ORIGIN}/api/pipeline/7?x=1`, ORIGIN)).toBe(true);
    expect(urlMatches('/api/pipeline', 'https://evil.example.org/api/pipeline', ORIGIN)).toBe(false);
  });
  it('never presses dangerous controls and needs a per-case entry for write-like ones', () => {
    const el = (name: string) => ({ ref: 'e1', tag: 'button', role: 'button', name });
    const rules = { allowActions: [{ case: 'TC-1', name: 'Add to Pipeline' }, { case: 'TC-1', name: 'Send' }] };
    const open = new RegressionGuard(config({ ...rules, readOnly: false }));
    open.caseId = 'TC-1';
    expect(open.reviewControl(el('Add to Pipeline'))).toBeNull();
    expect(open.reviewControl(el('Send'))).toContain('never');
    expect(open.reviewControl(el('Sign out'))).toContain('never');
    expect(open.reviewControl(el('Invite'))).toContain('not in allowActions');
    for (const fine of ['Deal Sharing', 'Show older shared deals', 'Crypto', 'Investment stage']) expect(open.reviewControl(el(fine)), fine).toBeNull();
    const closed = new RegressionGuard(config(rules));
    closed.caseId = 'TC-1';
    expect(closed.reviewControl(el('Add to Pipeline'))).toContain('read-only');
  });
  it('keeps resource hosts usable without making them navigable', () => {
    const p = new TargetPolicy({ targetUrl: `${ORIGIN}/`, scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: false } }, [ORIGIN], ['https://api.example.com']);
    expect(p.isResourceAllowed('https://api.example.com/v1')).toBe(true);
    expect(p.isRequestAllowed('https://api.example.com/v1')).toBe(false);
    expect(p.isNavigationAllowed('https://api.example.com/v1')).toBe(false);
    expect(p.isResourceAllowed('https://other.example.com/')).toBe(false);
  });
});

describe('privacy', () => {
  it('hides contact details, amounts, terms and chosen columns everywhere', () => {
    const c = config({ privacy: { terms: ['Jane Roe'], columns: ['owner'] } });
    const obs = {
      url: `${ORIGIN}/`,
      textExcerpt: 'Jane Roe jane@example.com (555) 123-4567 raised $12.5M, led by Sam Poe on 2026-01-05',
      elements: [{ ref: 'e1', tag: 'a', role: 'link', name: 'Sam Poe' }],
      tables: [{ headers: ['Name', 'Owner'], rows: [['Acme', 'Sam Poe']], footer: [] }],
    } as unknown as Observation;
    const sent = JSON.stringify(maskObservation(obs, c.privacy));
    for (const secret of ['Jane Roe', 'jane@example.com', '123-4567', '12.5M', 'Sam Poe']) expect(sent).not.toContain(secret);
    expect(sent).toContain('Acme');
    expect(sent).toContain('2026-01-05');
    expect(privacyRedactor(config({ privacy: { maskAmounts: false } }).privacy).text('$5')).toBe('$5');
  });
});

describe('local checks', () => {
  const row = (...cells: string[]) => ({ cells, text: cells.join(' ') });
  const view: View = {
    headers: ['Name', 'Tags', 'Value'],
    groups: [
      { label: 'Open', rows: [row('Acme', 'Crypto Gaming', '$2M'), row('Beta', 'Crypto', '$900K'), row('Cato', 'Crypto', '—')] },
      { label: 'Closed', rows: [row('Aero', 'Gaming', '$1B'), row('Zed', 'Gaming', '$3')] },
    ],
    options: ['Fintech', 'FinTech', 'Health'],
    text: 'Round: A\nIndustry\nHealth\n',
  };
  const check = (req: Partial<AssertionRequest>, v = view, memory = newMemory()) =>
    evaluate({ assertion: 'rows_count', values: [], column: '', text: '', op: '', count: 0, direction: '', valueType: '', label: '', field: '', ...req }, v, memory);

  it('reads numbers, dates and blanks', () => {
    expect(parseValue('$1.5B', 'number')).toBe(1.5e9);
    expect(parseValue('$900K', 'number')).toBe(900_000);
    expect(parseValue('—', 'number')).toBeUndefined();
    expect(parseValue('Jan 5, 2026', 'date')).toBeLessThan(parseValue('Feb 1, 2026', 'date') as number);
  });
  it('checks sorting within each group, with blanks at one end', () => {
    expect(check({ assertion: 'rows_sorted', column: 'Value', direction: 'desc', valueType: 'number' }).status).toBe('pass');
    expect(check({ assertion: 'rows_sorted', column: 'Name', direction: 'asc' }).status).toBe('pass');
    expect(check({ assertion: 'rows_sorted', column: 'Value', direction: 'asc', valueType: 'number' }).status).toBe('fail');
    expect(check({ assertion: 'rows_sorted', column: 'Missing' }).status).toBe('error');
  });
  it('filters, counts and duplicates', () => {
    expect(check({ assertion: 'every_row_matches_any', values: ['Crypto', 'Gaming'] }).status).toBe('pass');
    expect(check({ assertion: 'every_row_matches_all', values: ['Crypto', 'Gaming'] }).status).toBe('fail');
    expect(check({ assertion: 'rows_count', text: 'Acme', op: 'eq', count: 1 }).status).toBe('pass');
    expect(check({ assertion: 'options_no_case_duplicates' }).status).toBe('fail');
    expect(check({ assertion: 'options_sorted' }).status).toBe('pass');
  });
  it('never passes on nothing, or on a hidden value', () => {
    const empty: View = { headers: [], groups: [], options: [], text: 'No matching deals' };
    expect(check({ assertion: 'every_row_matches_any', values: ['x'] }, empty).status).toBe('error');
    expect(check({ assertion: 'empty_state' }, empty).status).toBe('pass');
    expect(check({ assertion: 'text_visible', text: '[REDACTED]' }).status).toBe('error');
  });
  it('compares snapshots and captured fields', () => {
    const memory = newMemory();
    memory.snapshots.set('start', ['acme crypto gaming $2m']);
    expect(check({ assertion: 'rows_match_snapshot', label: 'start' }, view, memory).status).toBe('fail');
    expect(fieldValue(view, 'Round')).toBe('A');
    memory.captures.set('ind', 'Health');
    expect(check({ assertion: 'field_matches_capture', field: 'Industry', label: 'ind' }, view, memory).status).toBe('pass');
  });
});

describe('verdicts', () => {
  const a = (status: 'pass' | 'fail' | 'error') => ({ assertion: 'rows_count' as const, status, expected: '', actual: '' });
  const v = (o: Partial<Parameters<typeof decideVerdict>[0]>) => decideVerdict({ assertions: [], coverage: 'full', blockedWrites: [], refusedControls: [], ...o }).status;
  it('needs a passing local check that covers the expectation to pass', () => {
    expect(v({ assertions: [a('pass')] })).toBe('Pass');
    expect(v({})).toBe('Inconclusive');
    expect(v({ assertions: [a('error')] })).toBe('Inconclusive');
    expect(v({ assertions: [a('pass')], coverage: 'partial' })).toBe('Inconclusive');
  });
  it('fails on any failed check, unless the guard itself interfered', () => {
    expect(v({ assertions: [a('pass'), a('fail')] })).toBe('Fail');
    expect(v({ assertions: [a('fail')], blockedWrites: ['POST /x'] })).toBe('Blocked');
    expect(v({ assertions: [a('fail')], refusedControls: ['"Add" refused'] })).toBe('Blocked');
    expect(v({ refusedControls: ['"Send" refused'] })).toBe('Blocked');
    expect(v({ assertions: [a('pass')], interrupted: 'HTTP 429' })).toBe('Blocked');
    expect(v({ coverage: 'blocked' })).toBe('Blocked');
  });
});

describe('lifetime spending limit', () => {
  it('counts earlier spend against the configured ceiling', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'qa-ledger-'));
    try {
      writeFileSync(path.join(dir, 'usage-ledger.json'), JSON.stringify({ version: 1, entries: [{ id: '1', runId: 'old', status: 'settled', actualUsd: 19.45, reservedUsd: 19.45 }] }));
      const env = { LIVE_VERIFIED_FUNDS_USD: '100', LIVE_AGGREGATE_CAP_USD: '20' };
      expect(ledgerFromEnv(dir, env).remainingAggregateUsd()).toBeCloseTo(0.55, 6);
      expect(ledgerFromEnv(dir, { ...env, LIVE_AGGREGATE_CAP_USD: '34.45' }).remainingAggregateUsd()).toBeCloseTo(15, 6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
