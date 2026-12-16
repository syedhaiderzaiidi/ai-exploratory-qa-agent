import { describe, expect, it } from 'vitest';
import { toHtml, toMarkdown } from '../../src/agent/reporting.ts';
import { scoreRun, fmtMetric } from '../../src/evaluator/score.ts';
import type { Finding, RunReport } from '../../src/shared/schemas.ts';

function finding(partial: Partial<Finding>): Finding {
  return {
    id: 'F-1',
    title: 'T',
    description: 'D',
    classification: 'confirmed-defect',
    severity: 'major',
    priority: 'P2',
    confidence: 'high',
    verificationStatus: 'reproduced',
    applicationUrl: 'http://127.0.0.1:4310/cart',
    preconditions: [],
    reproductionSteps: ['Open cart'],
    expectedResult: 'E',
    actualResult: 'A',
    consoleErrors: [],
    networkErrors: [],
    browser: 'Chromium',
    viewport: { width: 1280, height: 800 },
    timestamp: '2026-12-13T00:00:00.000Z',
    ...partial,
  };
}

function report(findings: Finding[]): RunReport {
  return {
    schemaVersion: 1,
    id: '00000000-0000-4000-8000-000000000000',
    status: 'completed',
    config: { targetUrl: 'http://127.0.0.1:4310/', requirements: 'x', credentialsProvided: true, maxSteps: 20, budgetUsd: 0, scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: true }, provider: 'deterministic' },
    provider: { id: 'deterministic', label: 'Deterministic harness (no AI)', live: false },
    requirements: [],
    steps: [],
    checks: [],
    scenarios: [],
    findings,
    summary: { scenariosAttempted: 1, passed: 0, failed: 1, blocked: 0, confirmedDefects: 1, suspectedDefects: 0, observations: 0, requirementsCovered: 1, requirementsTotal: 1, coveragePct: 100, stopReason: 'done', reproductionAttempted: true },
    usage: { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, actualCostUsd: 0, mock: true },
    environment: { browser: 'Chromium', playwright: '1.66.0', node: 'v26', app: '0.1.0' },
    startedAt: '2026-12-13T00:00:00.000Z',
    durationMs: 1000,
  };
}

describe('exports', () => {
  it('escapes page-derived text in HTML exports (no script injection)', () => {
    const html = toHtml(report([finding({ title: '<script>alert(1)</script>', actualResult: '<img src=x onerror=alert(1)>' })]));
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<img src=x');
  });

  it('produces a Jira-ready Markdown report with all required fields', () => {
    const md = toMarkdown(report([finding({ requirementId: 'REQ-CART-02' })]));
    for (const field of ['Severity', 'Suggested priority', 'Confidence', 'Verification', 'Application URL', 'Browser / viewport', 'Steps to reproduce', 'Expected result', 'Actual result']) {
      expect(md).toContain(field);
    }
    expect(md).toContain('no paid inference');
  });
});

describe('benchmark scoring', () => {
  const cartTotal = finding({ requirementId: 'REQ-CART-02', checkType: 'total_equals_sum' });

  it('counts a matching confirmed finding as a true positive', () => {
    const s = scoreRun(report([cartTotal]), ['cart-total-drops-line']);
    expect(s.truePositives).toEqual(['cart-total-drops-line']);
    expect(s.precision).toBe(1);
    expect(s.recall).toBe(1);
  });

  it('counts a confirmed finding in a clean configuration as a false positive; recall is N/A', () => {
    const s = scoreRun(report([cartTotal]), []);
    expect(s.falsePositives).toHaveLength(1);
    expect(s.precision).toBe(0);
    expect(s.recall).toBeNull();
    expect(fmtMetric(s.recall)).toBe('N/A');
  });

  it('marks precision N/A when nothing was reported, and counts misses', () => {
    const s = scoreRun(report([]), ['search-case-sensitive']);
    expect(s.precision).toBeNull();
    expect(s.recall).toBe(0);
    expect(s.falseNegatives).toEqual(['search-case-sensitive']);
  });

  it('requires both requirement and check type to match; suspected findings are reported separately', () => {
    const wrongCheck = finding({ requirementId: 'REQ-CART-02', checkType: 'line_subtotals_consistent' });
    const suspected = finding({ classification: 'suspected-defect', verificationStatus: 'not-reproduced', requirementId: 'REQ-CART-02', checkType: 'total_equals_sum' });
    const s = scoreRun(report([wrongCheck, suspected]), ['cart-total-drops-line']);
    expect(s.truePositives).toEqual([]);
    expect(s.falsePositives).toHaveLength(1);
    expect(s.suspectedMatchingDefects).toBe(1);
    expect(s.reproductionRate).toBe(0.5);
  });
});
