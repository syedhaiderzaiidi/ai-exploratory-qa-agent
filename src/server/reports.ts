import { readFile } from 'node:fs/promises';
import type http from 'node:http';
import type { HybridStore } from '../agent/hybrid/store.ts';
import type { RunStore } from '../agent/store.ts';
import { isAccepted } from '../quality/records.ts';
import { TRUST_SCOPE_NOTICE } from '../quality/gates.ts';
import {
  buildDefectReport,
  buildExecutionReport,
  buildExecutiveReport,
  defectMarkdown,
  executionMarkdown,
  executiveMarkdown,
  htmlToPdf,
  jiraCsv,
  redactReport,
  renderDefectHtml,
  renderExecutionHtml,
  renderExecutiveHtml,
  requirementLookup,
  type DefectReport,
  type ExecutionReport,
} from '../reports/index.ts';
import type { Workspace } from './insights.ts';

/**
 * Report and export routes:
 *   GET /api/insights/reports/{defect|execution|executive|jira}?execution=<run|hybrid>:<id>[&defect=<id>][&format=html|md|json|pdf|csv][&include=accepted|standing]
 * Every export is built from stored data and redacted once more before it leaves.
 */

export interface ReportRouteDeps {
  runs: RunStore;
  hybrid: HybridStore;
  workspace: () => Promise<Workspace>;
  /** Values that must never appear in an export, in addition to the built-in credential patterns. */
  secrets?: Array<string | undefined>;
  /** Replaceable so tests need no browser. */
  pdf?: (html: string) => Promise<Buffer>;
  /** Total picture bytes embedded in one HTML or PDF report. */
  imageBudgetBytes?: number;
}

const TYPES = ['defect', 'execution', 'executive', 'jira'] as const;
type ReportType = (typeof TYPES)[number];
const FORMATS = ['html', 'md', 'json', 'pdf', 'csv'] as const;
type Format = (typeof FORMATS)[number];
const KEY = /^(run|hybrid):[a-f0-9-]{36}$/;
const DEFAULT_IMAGE_BUDGET = 24 * 1024 * 1024;

const ALLOWED: Record<ReportType, Format[]> = {
  defect: ['html', 'md', 'json', 'pdf'],
  execution: ['html', 'md', 'json', 'pdf'],
  executive: ['html', 'md', 'json', 'pdf'],
  jira: ['csv'],
};

const MIME: Record<Format, string> = {
  html: 'text/html; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  pdf: 'application/pdf',
  csv: 'text/csv; charset=utf-8',
};

function send(res: http.ServerResponse, status: number, body: string | Buffer, headers: Record<string, string>) {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function fail(res: http.ServerResponse, status: number, error: string) {
  send(res, status, JSON.stringify({ error }), { 'Content-Type': 'application/json; charset=utf-8' });
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 80);

async function embedImages(reports: DefectReport[], deps: ReportRouteDeps): Promise<Map<string, string>> {
  const budget = deps.imageBudgetBytes ?? DEFAULT_IMAGE_BUDGET;
  const out = new Map<string, string>();
  let used = 0;
  for (const d of reports) {
    for (const e of d.evidence) {
      for (const ref of [e.before, e.after, e.single]) {
        if (!ref || out.has(ref.url)) continue;
        const f = ref.file;
        try {
          const path = f.store === 'runs' ? deps.runs.screenshotPath(f.executionId, f.file) : deps.hybrid.screenshotPath(f.executionId, f.file);
          const bytes = await readFile(path);
          if (used + bytes.length > budget) continue;
          used += bytes.length;
          out.set(ref.url, `data:image/png;base64,${bytes.toString('base64')}`);
        } catch {
          /* a missing picture is reported in the document, not guessed */
        }
      }
    }
  }
  return out;
}

export async function handleReports(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: ReportRouteDeps): Promise<boolean> {
  const m = /^\/api\/insights\/reports\/([a-z]+)$/.exec(url.pathname);
  if (!m) return false;
  if ((req.method ?? 'GET') !== 'GET') {
    fail(res, 405, 'Reports are read with GET');
    return true;
  }
  const type = m[1] as ReportType;
  if (!TYPES.includes(type)) {
    fail(res, 404, 'Unknown report type');
    return true;
  }
  const format = (url.searchParams.get('format') ?? (type === 'jira' ? 'csv' : 'html')) as Format;
  if (!FORMATS.includes(format) || !ALLOWED[type].includes(format)) {
    fail(res, 400, `The ${type} report is available as ${ALLOWED[type].join(', ')}`);
    return true;
  }
  const key = url.searchParams.get('execution') ?? '';
  if (!KEY.test(key)) {
    fail(res, 400, 'Give execution as run:<id> or hybrid:<id>');
    return true;
  }
  const w = await deps.workspace();
  const a = w.assessments.find((x) => x.summary.key === key);
  if (!a) {
    fail(res, 404, 'Execution not found');
    return true;
  }
  const secrets = deps.secrets ?? [];
  const generatedAt = new Date().toISOString();
  const stem = safeName(`${type}-${a.summary.label ?? a.summary.id.slice(0, 8)}`);
  const download = (name: string) => ({ 'Content-Disposition': `attachment; filename="${safeName(name)}"` });
  const pageHeaders = { 'Content-Security-Policy': "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'" };

  let json: unknown;
  let html: (() => Promise<string>) | undefined;
  let md = '';
  let name = stem;

  if (type === 'defect') {
    const id = url.searchParams.get('defect') ?? '';
    const record = a.records.find((r) => r.id === id);
    if (!record) {
      fail(res, 404, 'Defect not found in this execution');
      return true;
    }
    const report = redactReport(buildDefectReport(record, { generatedAt, requirementText: requirementLookup(a) }), secrets);
    json = report;
    md = defectMarkdown(report);
    html = async () => renderDefectHtml(report, { images: await embedImages([report], deps) });
    name = `defect-${record.id}`;
  } else if (type === 'execution') {
    const report: ExecutionReport = redactReport(buildExecutionReport(a, TRUST_SCOPE_NOTICE, generatedAt), secrets);
    json = report;
    md = executionMarkdown(report);
    html = async () => renderExecutionHtml(report, { images: await embedImages(report.defects, deps) });
  } else if (type === 'executive') {
    const report = redactReport(buildExecutiveReport(a, TRUST_SCOPE_NOTICE, generatedAt), secrets);
    json = report;
    md = executiveMarkdown(report);
    html = async () => renderExecutiveHtml(report);
    name = `executive-summary-${stem.replace(/^executive-/, '')}`;
  } else {
    const include = url.searchParams.get('include') === 'accepted' ? 'accepted' : 'standing';
    const lookup = requirementLookup(a);
    const records = a.records.filter((r) => (include === 'accepted' ? isAccepted(r) : r.state !== 'rejected' && r.state !== 'duplicate'));
    const reports = redactReport(
      records.map((r) => buildDefectReport(r, { generatedAt, requirementText: lookup })),
      secrets,
    );
    send(res, 200, jiraCsv(reports), { 'Content-Type': MIME.csv, ...download(`jira-${include}-${stem.replace(/^jira-/, '')}.csv`) });
    return true;
  }

  switch (format) {
    case 'json':
      send(res, 200, JSON.stringify(json, null, 2), { 'Content-Type': MIME.json, ...download(`${name}.json`) });
      break;
    case 'md':
      send(res, 200, md, { 'Content-Type': MIME.md, ...download(`${name}.md`) });
      break;
    case 'html':
      send(res, 200, await html!(), { 'Content-Type': MIME.html, ...pageHeaders });
      break;
    case 'pdf': {
      try {
        const pdf = await (deps.pdf ?? htmlToPdf)(await html!());
        send(res, 200, pdf, { 'Content-Type': MIME.pdf, ...download(`${name}.pdf`) });
      } catch (e) {
        fail(res, 500, `The PDF could not be produced: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}. PDF export needs the Playwright Chromium browser (npx playwright install chromium); the HTML export prints to PDF from any browser.`);
      }
      break;
    }
    default:
      fail(res, 400, 'Unsupported format');
  }
  return true;
}
