import { describe, expect, it } from 'vitest';
import { resultsFromRun, sweepResults } from '../../src/agent/hybrid/evidence.ts';
import { finish } from '../../src/agent/hybrid/orchestrator.ts';
import { buildMetrics } from '../../src/agent/hybrid/registry.ts';
import { hybridToHtml, hybridToMarkdown } from '../../src/agent/hybrid/report.ts';
import type { HybridReport } from '../../src/shared/hybrid.ts';
import type { Finding, RunReport } from '../../src/shared/schemas.ts';
import { criteria, limits, requirements } from '../support/hybrid.ts';

/** Nothing the exploration recorded may be absent from the hybrid report. */

const finding = (id: string, title: string, classification: Finding['classification'], extra: Partial<Finding> = {}): Finding => ({
  id,
  title,
  description: '',
  classification,
  severity: 'major',
  priority: 'P2',
  confidence: 'medium',
  verificationStatus: 'not-attempted',
  applicationUrl: 'http://127.0.0.1:4310/',
  preconditions: ['Signed out'],
  reproductionSteps: [`Steps of ${id}`],
  expectedResult: `Expected of ${id}`,
  actualResult: `Actual of ${id}`,
  consoleErrors: [],
  networkErrors: [],
  browser: 'Chromium',
  viewport: { width: 1280, height: 800 },
  timestamp: '2026-10-01T10:00:00.000Z',
  ...extra,
});

const stuck = (id: string, control: string) => finding(id, `Loading indicator still visible 8 s after "${control}"`, 'confirmed-defect', { verificationStatus: 'reproduced', actualResult: 'Still showing span', discoverySource: 'invariant' });

const check = (checkType: string, status: string, actual: string) => ({
  step: { index: 0, action: { type: 'check', params: {} }, outcome: 'ok', urlBefore: 'http://127.0.0.1:4310/cart', urlAfter: 'http://127.0.0.1:4310/cart', timestamp: '2026-10-01T10:00:00.000Z' },
  check: { stepIndex: 0, requirementId: 'REQ-CART-02', checkType, status, expected: 'The total adds up', actual, url: 'http://127.0.0.1:4310/cart' },
});

function hybrid(findings: Finding[], checked?: ReturnType<typeof check>): HybridReport {
  const run = {
    id: 'ai-execution',
    config: { targetUrl: 'http://127.0.0.1:4310/', credentialsProvided: false },
    account: { alias: 'none', role: 'Visitor' },
    steps: checked ? [checked.step] : [],
    checks: checked ? [checked.check] : [],
    findings,
  } as unknown as RunReport;
  const { results, suspicions } = resultsFromRun(run, criteria, 'ai');
  return finish({
    schemaVersion: 1,
    id: 'hybrid-execution',
    mode: 'hybrid',
    status: 'completed',
    stopReason: 'Finished',
    targetUrl: run.config.targetUrl,
    account: { alias: 'none', role: 'Visitor' },
    appVersion: 'unknown',
    createdAt: '2026-10-01T10:00:00.000Z',
    limits: limits(),
    budgetUsd: 0,
    requirements,
    criteria,
    sources: [],
    results: { ai: results, deterministic: sweepResults(run, criteria), assisted: [] },
    aiSuspicions: suspicions,
    findingLedger: findings.map((f) => ({ findingId: f.id, title: f.title, classification: f.classification, actual: f.actualResult, destination: 'missing' })),
    comparisons: [],
    investigations: [],
    defects: [],
    coverage: { rows: [], totals: { criteria: 0, attempted: 0, ai: 0, deterministic: 0, independentlyVerified: 0, combined: 0 } },
    candidates: [],
    phases: [],
    metrics: buildMetrics({ defects: [], comparisons: [], investigations: [], independentlyVerified: 0, criteria: 0, phases: [] }),
    notices: [],
  });
}

const CLASSES: Finding['classification'][] = ['confirmed-defect', 'suspected-defect', 'accessibility-violation', 'usability-concern', 'automation-failure', 'environment-issue', 'inconclusive', 'observation', 'blocked-test'];

describe('findings carried into the hybrid report', () => {
  it('names a finding of every class in both written reports, and counts them', () => {
    const report = hybrid(CLASSES.map((c, i) => finding(`F-${i}`, `Title of ${c}`, c)));
    for (const text of [hybridToMarkdown(report), hybridToHtml(report)]) {
      for (const c of CLASSES) expect(text).toContain(`Title of ${c}`);
      expect(text).toContain('Exploration recorded 9 finding(s): 4 reported below in 4 entries, 5 listed as not a problem report, 0 missing');
    }
    expect(report.notices).toEqual([]);
    expect(report.metrics).toMatchObject({ aiFindings: 2, suspectedDefects: 2, accessibilityFindings: 1, usabilityFindings: 1 });
  });

  it('keeps the title, expectation, severity and steps the run gave', () => {
    const [d] = hybrid([finding('F-1', 'Images have no alternative text', 'accessibility-violation', { severity: 'critical', priority: 'P1' })]).defects;
    expect(d).toMatchObject({ kind: 'accessibility', title: 'Images have no alternative text', severity: 'critical', priority: 'P1', expected: 'Expected of F-1', steps: ['Steps of F-1'], status: 'suspected', awaitingReview: true });
  });

  it('reports a defect a rule confirmed as confirmed, and only when it was reproduced', () => {
    expect(hybrid([stuck('F-1', 'Subscribe')]).defects[0]).toMatchObject({ status: 'confirmed', awaitingReview: false, kind: 'defect' });
    expect(hybrid([{ ...stuck('F-1', 'Subscribe'), verificationStatus: 'not-reproduced' }]).defects[0]).toMatchObject({ status: 'suspected', awaitingReview: true });
  });

  it('shows one rule firing on many controls once, and keeps unrelated rules on one item apart', () => {
    const report = hybrid([
      stuck('F-1', 'Subscribe'),
      stuck('F-2', 'Basket'),
      finding('F-3', 'Text must have enough contrast', 'accessibility-violation', { actualResult: 'h3 "Huila Sunrise"' }),
      finding('F-4', 'Links must be reachable by keyboard', 'accessibility-violation', { actualResult: 'a "Huila Sunrise"' }),
    ]);
    expect(report.defects.map((d) => d.findingIds)).toEqual([['F-1', 'F-2'], ['F-3'], ['F-4']]);
    expect(report.defects[0]!.title).toContain('noted 2 times');
    expect(report.defects[0]!.actual).toContain('Basket');
  });

  it('does not repeat a finding its check result already states', () => {
    const f = finding('F-1', 'Total is wrong', 'suspected-defect', { requirementId: 'REQ-CART-02', checkType: 'total_equals_sum', actualResult: 'Total shown €9' });
    const report = hybrid([f], check('total_equals_sum', 'fail', 'Total shown €9'));
    expect(report.defects).toHaveLength(1);
    expect(report.defects[0]!.findingIds).toEqual(['F-1']);
  });

  it('still reports a checked finding that no check result states', () => {
    const f = finding('F-1', 'Total is wrong', 'suspected-defect', { requirementId: 'REQ-GONE-01', checkType: 'total_equals_sum' });
    expect(hybrid([f]).defects.map((d) => d.findingIds)).toEqual([['F-1']]);
  });

  it('says so at the top of the report when a finding is lost', () => {
    const report = hybrid([finding('F-1', 'A lost problem', 'suspected-defect')]);
    report.aiSuspicions = [];
    finish(finish(report));
    expect(report.notices).toEqual([expect.stringContaining('REPORT INCOMPLETE')]);
    expect(hybridToMarkdown(report)).toContain('F-1 "A lost problem"');
  });

  it('still opens reports saved before findings were tracked', () => {
    const report = hybrid([]);
    delete report.findingLedger;
    report.aiSuspicions = [{ executionId: 'ai-execution', text: 'The badge looks odd', steps: [], evidence: [] }];
    finish(report);
    expect(report.defects[0]).toMatchObject({ title: 'Suspected: The badge looks odd', severity: 'minor', expected: 'Not stated' });
    expect(hybridToMarkdown(report)).not.toContain('Exploration recorded');
  });
});
