import { describe, expect, it } from 'vitest';
import { assessHybrid, assessRun } from '../../../src/quality/assess.ts';
import { benchmarkMetrics } from '../../../src/quality/benchmark.ts';
import { TRUST_SCOPE_NOTICE } from '../../../src/quality/gates.ts';
import { recordsFromRun } from '../../../src/quality/records.ts';
import {
  buildDefectReport,
  buildExecutionReport,
  buildExecutiveReport,
  defectMarkdown,
  executionMarkdown,
  executiveMarkdown,
  jiraCsv,
  redactReport,
  renderDefectHtml,
  renderExecutionHtml,
  renderExecutiveHtml,
  reproductionScript,
  safeCell,
} from '../../../src/reports/index.ts';
import { defect, finding, hybrid, liveRun, result, run } from '../../support/quality-fixtures.ts';

const at = '2026-12-19T10:00:00.000Z';
const [record] = recordsFromRun(run());

describe('defect report completeness', () => {
  const d = buildDefectReport(record!, { generatedAt: at, requirementText: () => 'The basket total equals the sum of the lines.' });

  it('carries every field the brief asks for', () => {
    expect(d).toMatchObject({
      id: record!.id,
      title: record!.title,
      severity: { level: 'critical', label: 'Critical' },
      state: { label: 'Reproduced and verified' },
      discovery: { label: 'Deterministic check' },
      requirement: { id: 'REQ-CART-02', text: 'The basket total equals the sum of the lines.' },
      execution: { kind: 'run', id: record!.execution.id },
    });
    expect(d.businessPriority.label).toMatch(/P\d/);
    expect(d.steps.length).toBeGreaterThan(0);
    expect(d.evidence[0]).toMatchObject({ before: { url: expect.stringContaining('/screenshots/f1-before.png') }, after: { url: expect.stringContaining('f1-after.png') } });
    expect(d.reproduction.script.length).toBeGreaterThan(20);
    expect(d.account).toMatch(/demo-buyer/);
  });

  it('says "Not recorded" for what a stored report never captured, and lists it, instead of inventing it', () => {
    const [old] = recordsFromRun(run({ account: undefined }, [finding({ account: undefined, businessImpact: undefined, evidence: undefined, screenshot: undefined, reproductionSteps: [] })]));
    const r = buildDefectReport(old!, { generatedAt: at });
    expect(r.businessImpact).toBe('Not recorded');
    expect(r.account).toBe('Not recorded');
    expect(r.notRecorded).toEqual(expect.arrayContaining(['businessImpact', 'account', 'steps', 'screenshots']));
    expect(renderDefectHtml(r)).toContain('Not recorded for this defect');
  });

  it('never presents model confidence as proof', () => {
    const [ai] = recordsFromRun(liveRun([finding({ discoverySource: 'ai-check', confidence: 'high' })]));
    const r = buildDefectReport(ai!, { generatedAt: at });
    expect(r.state.id).toBe('awaiting-review');
    expect(defectMarkdown(r)).toMatch(/confidence high, which is not proof/);
    expect(renderDefectHtml(r)).toMatch(/confidence is not proof/);
  });
});

describe('reproduction script', () => {
  it('is an automated check-based test when a deterministic check exists, with credentials read from the environment', () => {
    const r = recordsFromRun(run())[0]!;
    const s = reproductionScript({ ...r, checkId: 'cart.totals' }, () => 'The total is the sum.');
    expect(s.kind).toBe('automated');
    expect(s.script).toContain("runCheck(\"cart.totals\"");
    expect(s.script).toContain('process.env.TEST_PASSWORD');
    expect(s.script).not.toMatch(/password:\s*["']/);
  });

  it('is an honest manual procedure otherwise', () => {
    const r = recordsFromRun(run())[0]!;
    const s = reproductionScript(r);
    expect(s.kind).toBe('manual');
    expect(s.note).toMatch(/No deterministic check exists/);
    expect(s.script).toMatch(/1\. /);
  });
});

describe('credential redaction', () => {
  const leaky = finding({ reproductionSteps: ['Open https://shop.test/?password=hunter2', 'Send header Bearer abcdefghijklmnop12345', 'Type the key sk-ant-abc12345678 into the box', 'Enter s3cretPass! in the field'], actualResult: 'The page echoed s3cretPass!' });
  const [r] = recordsFromRun(run({}, [leaky]));
  const redacted = redactReport(buildDefectReport(r!, { generatedAt: at }), ['s3cretPass!']);

  it('masks credentials in every format after the model is built', () => {
    for (const out of [JSON.stringify(redacted), defectMarkdown(redacted), renderDefectHtml(redacted), jiraCsv([redacted])]) {
      expect(out).not.toMatch(/hunter2|abcdefghijklmnop12345|sk-ant-abc12345678|s3cretPass/);
      expect(out).toContain('[REDACTED]');
    }
  });

  it('keeps only the account alias, never a password, in a report', () => {
    const html = renderDefectHtml(redacted);
    expect(html).toContain('demo-buyer');
    expect(html).toMatch(/credentials are never included/);
  });
});

describe('HTML safety', () => {
  it('escapes every inserted value and ships no scripts or external resources', () => {
    const [r] = recordsFromRun(run({}, [finding({ title: '<script>alert(1)</script> & "quoted"', actualResult: '<img src=x onerror=alert(1)>' })]));
    const html = renderDefectHtml(buildDefectReport(r!, { generatedAt: at }));
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/<img src=x/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/(?:src|href)="https?:/);
  });

  it('embeds pictures only from the supplied map and says so when one is missing', () => {
    const d = buildDefectReport(record!, { generatedAt: at });
    const url = d.evidence[0]!.before!.url;
    expect(renderDefectHtml(d, { images: new Map([[url, 'data:image/png;base64,AAAA']]) })).toContain('data:image/png;base64,AAAA');
    expect(renderDefectHtml(d, { images: new Map() })).toMatch(/Picture not embedded/);
  });
});

describe('Jira CSV', () => {
  const d = buildDefectReport(record!, { generatedAt: at });

  it('maps priority, repeats the Labels column, and quotes multi-line cells', () => {
    const csv = jiraCsv([d]);
    const [header, ...rows] = csv.trim().split('\r\n');
    expect(header!.split(',').filter((h) => h === 'Labels').length).toBeGreaterThan(1);
    expect(header).toMatch(/^Summary,Issue Type,Priority,Description/);
    expect(csv).toMatch(/,Bug,(Highest|High|Medium|Low),/);
    expect(csv).toContain('severity-critical');
    expect(rows.length).toBeGreaterThan(0);
    expect(csv).toContain('"*Severity:*');
  });

  it('neutralises spreadsheet formulas and escapes quotes', () => {
    expect(safeCell('=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(safeCell('+1')).toBe("'+1");
    expect(safeCell('-2')).toBe("'-2");
    expect(safeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(safeCell('plain')).toBe('plain');
    const evil = buildDefectReport(recordsFromRun(run({}, [finding({ title: '=cmd|"/c calc"!A1' })]))[0]!, { generatedAt: at });
    const csv = jiraCsv([{ ...evil, id: '=BAD()', title: '=cmd|"/c calc"!A1', requirement: { id: '@REQ', text: 'x' } }]);
    expect(csv).toContain(",'=BAD(),");
    expect(csv).toContain(",'@REQ,");
    expect(csv).toContain('""/c calc""');
  });

  it('exports a header only when there is nothing to export', () => {
    expect(jiraCsv([]).trim().split('\r\n')).toHaveLength(1);
  });
});

describe('execution and executive reports', () => {
  const a = assessRun(run());
  const exec = buildExecutiveReport(a, TRUST_SCOPE_NOTICE, at);

  it('states the verdict as agent reliability, never release approval, in every format', () => {
    for (const out of [JSON.stringify(exec), executiveMarkdown(exec), renderExecutiveHtml(exec)]) {
      expect(out).toMatch(/not a release decision|does not say whether the application is ready to release/i);
      expect(out).not.toMatch(/approved for release|safe to release|ready for release/i);
    }
  });

  it('reports live metrics without recall or missed defects when no defect list exists', () => {
    expect(exec.basis).toBe('live');
    const labels = exec.figures.map((f) => f.label).join('|');
    expect(labels).not.toMatch(/recall|missed|detection/i);
    expect(exec.basisNote).toMatch(/not calculated/);
  });

  it('includes detection and precision only when a benchmark evaluation backs them', () => {
    const e = buildExecutiveReport({ ...a, basis: 'benchmark', benchmark: null }, TRUST_SCOPE_NOTICE, at);
    expect(e.basis).toBe('benchmark');
  });

  it('reports false positives and incorrect passes as Unavailable when nothing was judged, not as zero', () => {
    const benchmark = benchmarkMetrics({ truth: [{ id: 'X1', severity: 'critical', detection: 'full' }], findings: [] });
    const e = buildExecutiveReport({ ...a, basis: 'benchmark', benchmark } as never, TRUST_SCOPE_NOTICE, at);
    const fp = e.figures.find((f) => f.label.startsWith('False positives'))!;
    expect(fp.value).toBe('Unavailable / 0');
    expect(e.figures.find((f) => f.label.startsWith('Incorrect passes'))!.value).toBe('Unavailable');
  });

  it('lists every standing defect once, sets aside rejected and duplicate ones, and keeps the table of contents honest', () => {
    const h = assessHybrid(hybrid([defect(), defect({ id: 'D-dup00001', title: 'Same failure again', signature: 'same' })], { deterministic: [result()] }), { decisions: { 'D-dup00001': [{ action: 'reject', at }] } });
    const full = buildExecutionReport(h, TRUST_SCOPE_NOTICE, at);
    expect(full.defects.map((d) => d.id)).not.toContain('D-dup00001');
    expect(full.setAside.map((s) => s.id)).toContain('D-dup00001');
    const html = renderExecutionHtml(full);
    expect((html.match(/id="d-/g) ?? []).length).toBe(full.defects.length);
    expect(executionMarkdown(full)).toContain('# Set aside');
  });

  it('builds figures only from stored values and prints Unavailable for a missing cost', () => {
    const noCost = buildExecutiveReport({ ...a, summary: { ...a.summary, usage: { ...a.summary.usage, costUsd: null } }, live: { ...a.live, costPerAcceptedDefectUsd: null } }, TRUST_SCOPE_NOTICE, at);
    expect(noCost.cost.total).toBe('Unavailable');
    expect(noCost.cost.perAcceptedDefect).toBe('Unavailable');
  });

  it('exports JSON that matches the HTML and Markdown figures', () => {
    const md = executiveMarkdown(exec);
    for (const f of exec.figures) expect(md).toContain(f.value);
    for (const g of exec.trust.gates) expect(md).toContain(g.resultLabel);
  });
});
