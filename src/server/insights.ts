import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { HybridStore } from '../agent/hybrid/store.ts';
import type { RunStore } from '../agent/store.ts';
import { ReviewSchema, type HybridReport, type Review } from '../shared/hybrid.ts';
import type { RunReport } from '../shared/schemas.ts';
import { assessHybrid, assessRun, type AssessContext, type ExecutionAssessment } from '../quality/assess.ts';
import { DEFAULT_QUALITY_CONFIG, parseQualityConfig, type QualityConfig } from '../quality/config.ts';
import { parseEvaluation, type Evaluation } from '../quality/evaluation.ts';
import { TRUST_SCOPE_NOTICE } from '../quality/gates.ts';
import type { Decision } from '../quality/lifecycle.ts';
import { handleReports, type ReportRouteDeps } from './reports.ts';

/**
 * Read-side API of the V2.2 dashboard: figures computed on request from stored
 * executions, plus the one write it owns (review decisions, appended beside the
 * execution they are about). Nothing stored is modified.
 */

export interface InsightsOptions {
  dataDir: string;
  runs: RunStore;
  hybrid: HybridStore;
  env: NodeJS.ProcessEnv;
  readJson: (req: http.IncomingMessage) => Promise<unknown>;
  /** Called to learn whether an execution is still running. */
  isActive: (id: string) => boolean;
}

export interface LoadedConfig {
  config: QualityConfig;
  source: string;
  errors: string[];
}

export async function loadQualityConfig(dataDir: string, env: NodeJS.ProcessEnv): Promise<LoadedConfig> {
  const file = env.QUALITY_CONFIG?.trim() || path.join(dataDir, 'quality.config.json');
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return { config: DEFAULT_QUALITY_CONFIG, source: 'defaults', errors: [] };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { config: DEFAULT_QUALITY_CONFIG, source: 'defaults', errors: [`${path.basename(file)} is not valid JSON; defaults are in use.`] };
  }
  const parsed = parseQualityConfig(json);
  if (!parsed.ok) return { config: DEFAULT_QUALITY_CONFIG, source: 'defaults', errors: parsed.errors.map((e) => `${path.basename(file)}: ${e}`) };
  return { config: parsed.config, source: path.basename(file), errors: [] };
}

export async function loadEvaluations(dataDir: string): Promise<Evaluation[]> {
  const dir = path.join(dataDir, 'evaluations');
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Evaluation[] = [];
  for (const n of names) {
    try {
      const e = parseEvaluation(JSON.parse(await readFile(path.join(dir, n), 'utf8')));
      if (e) out.push(e);
    } catch {
      /* unreadable file: not an evaluation */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const toDecisions = (reviews: Review[]): Record<string, Decision[]> => {
  const out: Record<string, Decision[]> = {};
  for (const r of reviews.filter((x) => x.target === 'defect')) (out[r.id] ??= []).push({ action: r.action, classification: r.classification, note: r.note, at: r.at, openedAt: r.openedAt, duplicateOf: r.duplicateOf });
  return out;
};

const ExecutionKey = z.string().regex(/^(run|hybrid):[a-f0-9-]{36}$/);
const ReviewBody = ReviewSchema.omit({ target: true }).extend({ executionKey: ExecutionKey });

export interface Workspace {
  config: LoadedConfig;
  evaluations: Evaluation[];
  assessments: ExecutionAssessment[];
  /** Runs that are the exploration or verification half of a hybrid execution, keyed to that execution. */
  supersededBy: Map<string, string>;
  runs: Map<string, RunReport>;
  hybrids: Map<string, HybridReport>;
}

export function insightsRoutes(opts: InsightsOptions) {
  async function workspace(): Promise<Workspace> {
    const [config, evaluations, runList, hybridList] = await Promise.all([loadQualityConfig(opts.dataDir, opts.env), loadEvaluations(opts.dataDir), opts.runs.list(), opts.hybrid.list()]);
    const runs = new Map(runList.map((r) => [r.id, r]));
    const hybrids = new Map(hybridList.map((h) => [h.id, h]));
    const supersededBy = new Map<string, string>();
    for (const h of hybridList) {
      // The runs a hybrid execution is built from, and the reinvestigation runs it started, are part of it.
      const parts = [...h.sources.filter((s) => s.role === 'ai' || s.role === 'deterministic' || s.role === 'replay').map((s) => s.executionId), ...h.investigations.flatMap((i) => i.runIds)];
      for (const id of parts) if (runs.has(id) && !supersededBy.has(id)) supersededBy.set(id, h.id);
    }

    const evalFor = (id: string) => evaluations.find((e) => e.executionIds.includes(id));
    const assessments: ExecutionAssessment[] = [];
    for (const r of runList) {
      const ctx: AssessContext = { config: config.config, decisions: toDecisions(await opts.runs.reviews<Review>(r.id)), evaluation: evalFor(r.id) };
      assessments.push(assessRun(r, ctx));
    }
    for (const h of hybridList) {
      const aiSource = h.sources.find((s) => s.role === 'ai');
      const aiRun = aiSource ? runs.get(aiSource.executionId) : undefined;
      const ctx: AssessContext = {
        config: config.config,
        decisions: toDecisions(await opts.hybrid.reviews(h.id)),
        evaluation: evalFor(h.id) ?? evaluations.find((e) => h.sources.some((s) => e.executionIds.includes(s.executionId))),
        browserOf: (id) => runs.get(id)?.environment?.browser,
        agent: { model: aiRun?.provider.model ?? null, provider: aiRun?.provider.id ?? null, version: aiRun?.environment?.app ?? null },
      };
      assessments.push(assessHybrid(h, ctx));
    }
    assessments.sort((a, b) => b.summary.startedAt.localeCompare(a.summary.startedAt));
    return { config, evaluations, assessments, supersededBy, runs, hybrids };
  }

  const reportDeps: ReportRouteDeps = { runs: opts.runs, hybrid: opts.hybrid, workspace, secrets: [opts.env.TEST_PASSWORD, opts.env.ANTHROPIC_API_KEY, opts.env.SAUCEDEMO_PASSWORD] };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    const method = req.method ?? 'GET';
    if (!p.startsWith('/api/insights')) return false;

    if (p === '/api/insights/config' && method === 'GET') {
      const c = await loadQualityConfig(opts.dataDir, opts.env);
      json(res, 200, { ...c, scopeNotice: TRUST_SCOPE_NOTICE });
      return true;
    }
    if (p === '/api/insights/overview' && method === 'GET') {
      const w = await workspace();
      json(res, 200, {
        generatedAt: new Date().toISOString(),
        config: { source: w.config.source, errors: w.config.errors, weights: w.config.config.weights, gates: w.config.config.gates },
        scopeNotice: TRUST_SCOPE_NOTICE,
        executions: w.assessments.map((a) => ({ ...a.summary, supersededBy: w.supersededBy.get(a.summary.id) ?? null })),
        evaluations: w.evaluations.map((e) => ({ id: e.id, title: e.title, origin: e.origin, createdAt: e.createdAt, executionIds: e.executionIds, groundTruth: e.groundTruth, provider: e.provider ?? null, costUsd: e.costUsd, durationMs: e.durationMs, metrics: e.metrics, verdict: e.verdict, original: e.original ?? null, notes: e.notes })),
      });
      return true;
    }
    const one = /^\/api\/insights\/executions\/(run|hybrid)\/([a-f0-9-]{36})$/.exec(p);
    if (one && method === 'GET') {
      const w = await workspace();
      const a = w.assessments.find((x) => x.summary.key === `${one[1]}:${one[2]}`);
      if (!a) json(res, 404, { error: 'Execution not found' });
      else json(res, 200, { ...a, supersededBy: w.supersededBy.get(a.summary.id) ?? null, configSource: w.config.source });
      return true;
    }
    if (p === '/api/insights/defects' && method === 'GET') {
      const w = await workspace();
      const only = url.searchParams.get('execution');
      const scope = w.assessments.filter((a) => (only ? a.summary.key === only : !w.supersededBy.has(a.summary.id)));
      json(res, 200, { records: scope.flatMap((a) => a.records), executions: scope.map((a) => a.summary.key), hiddenAsPartOfHybrid: only ? [] : [...w.supersededBy.keys()] });
      return true;
    }
    if (p === '/api/insights/review' && method === 'POST') {
      const parsed = ReviewBody.safeParse(await opts.readJson(req));
      if (!parsed.success) return json(res, 400, { error: 'Invalid review', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }), true;
      const { executionKey, ...body } = parsed.data;
      const [kind, id] = executionKey.split(':') as ['run' | 'hybrid', string];
      if (opts.isActive(id)) return json(res, 409, { error: 'Review is available after the execution has finished.' }), true;
      if (body.action === 'reclassify' && !body.classification) return json(res, 400, { error: 'Choose a classification.' }), true;
      const known = kind === 'run' ? (await opts.runs.load(id))?.findings.some((f) => f.id === body.id) : (await opts.hybrid.load(id))?.defects.some((d) => d.id === body.id);
      if (!known) return json(res, 404, { error: 'No such defect in this execution' }), true;
      const review: Review = { target: 'defect', ...body, at: new Date().toISOString() };
      if (kind === 'run') await opts.runs.addReview(id, review as unknown as Record<string, unknown>);
      else await opts.hybrid.addReview(id, review);
      const w = await workspace();
      const a = w.assessments.find((x) => x.summary.key === executionKey)!;
      json(res, 201, { record: a.records.find((r) => r.id === body.id) ?? null, summary: a.summary });
      return true;
    }
    return handleReports(req, res, url, reportDeps);
  }

  return { handle, workspace };
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
