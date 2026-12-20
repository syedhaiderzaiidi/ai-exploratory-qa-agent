import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { executeHybrid, type HybridDeps, type HybridRequest } from '../agent/hybrid/orchestrator.ts';
import { hybridToHtml, hybridToJson, hybridToMarkdown } from '../agent/hybrid/report.ts';
import { redactReport } from '../reports/redact.ts';
import { reviewedCandidates, reviewedDefects, reviewQueue } from '../agent/hybrid/review.ts';
import { HybridStore, writeRegressionTest } from '../agent/hybrid/store.ts';
import { liveStatus } from '../agent/providers/anthropic.ts';
import type { AgentProvider } from '../agent/providers/types.ts';
import type { UsageLedger } from '../agent/budget.ts';
import type { RunStore } from '../agent/store.ts';
import { normalizeOrigin } from '../agent/policy.ts';
import { LimitsSchema, ModeSchema, ReviewSchema, type HybridReport, type Mode } from '../shared/hybrid.ts';
import { RunConfigSchema, type RunConfig } from '../shared/schemas.ts';

/** HTTP routes for hybrid executions. Same authorization and spend gates as ordinary runs. */

export interface HybridRoutesOptions {
  dataDir: string;
  runs: RunStore;
  ledger: UsageLedger;
  env: NodeJS.ProcessEnv;
  authorized: string[];
  sandboxOrigins?: string[];
  regressionDir: string;
  srcDir: string;
  buildProvider: (config: RunConfig, runId: string) => AgentProvider;
  /** True when no further execution may start. */
  busy: () => boolean;
  deps?: Partial<HybridDeps>;
  readJson: (req: http.IncomingMessage) => Promise<unknown>;
}

const Id = z.string().regex(/^[a-f0-9-]{36}$/);

const StartSchema = z.object({
  mode: ModeSchema,
  config: z.unknown().optional(),
  limits: LimitsSchema.partial().optional(),
  label: z.string().max(80).optional(),
  appVersion: z.string().max(80).optional(),
  aiRunId: Id.optional(),
  deterministicIds: z.array(Id).max(6).optional(),
  parentId: Id.optional(),
  only: z.array(z.string().max(300)).max(100).optional(),
});

/** Modes in which a model may be called, and so money may be spent. */
export const PAID_MODES: Mode[] = ['explore', 'hybrid', 'investigate'];

interface Active {
  controller: AbortController;
  report: HybridReport | null;
  progress: string[];
  done: Promise<void>;
}

export function hybridRoutes(opts: HybridRoutesOptions) {
  const store = new HybridStore(opts.dataDir);
  const active = new Map<string, Active>();

  function start(request: HybridRequest): string {
    const id = randomUUID();
    const controller = new AbortController();
    const run: Active = { controller, report: null, progress: [], done: Promise.resolve() };
    active.set(id, run);
    const live = request.config?.provider === 'anthropic' && PAID_MODES.includes(request.mode);
    const usesProvider = PAID_MODES.includes(request.mode) && !!request.config;
    run.done = executeHybrid(id, request, {
      runs: opts.runs,
      store,
      authorizedTargets: opts.authorized,
      sandboxOrigins: opts.sandboxOrigins,
      explorer: usesProvider ? (runId, config) => opts.buildProvider(config, runId) : undefined,
      // The rule-based harness cannot reason about a discrepancy, so only a real model is asked.
      investigator: live ? (runId, _budget, config) => opts.buildProvider(config, runId) : undefined,
      committedUsd: (runId) => opts.ledger.committedUsd(runId),
      signal: controller.signal,
      ...opts.deps,
      onEvent: (message) => {
        run.progress.push(message);
        if (run.progress.length > 200) run.progress.shift();
      },
      onUpdate: (report) => void (run.report = report),
    })
      .then(() => {})
      .catch((err: Error) => console.error('[hybrid] execution failed:', err.message))
      .finally(() => void active.delete(id));
    return id;
  }

  async function load(id: string): Promise<HybridReport | null> {
    return active.get(id)?.report ?? (await store.load(id));
  }

  async function view(id: string) {
    const report = await load(id);
    if (!report) return null;
    const reviews = await store.reviews(id);
    return {
      report,
      reviews,
      queue: reviewQueue(report, reviews),
      defects: reviewedDefects(report, reviews),
      candidates: reviewedCandidates(report, reviews),
      running: active.has(id),
      progress: active.get(id)?.progress.slice(-20) ?? [],
    };
  }

  async function begin(req: http.IncomingMessage, res: http.ServerResponse) {
    const parsed = StartSchema.safeParse(await opts.readJson(req));
    if (!parsed.success) return json(res, 400, { error: 'Invalid request', issues: issues(parsed.error) });
    const { config: rawConfig, ...rest } = parsed.data;
    let config: RunConfig | undefined;
    if (rest.mode !== 'reconcile') {
      const checked = RunConfigSchema.safeParse(rawConfig);
      if (!checked.success) return json(res, 400, { error: 'Invalid run configuration', issues: issues(checked.error) });
      config = checked.data;
      let origin: string;
      try {
        origin = normalizeOrigin(config.targetUrl);
      } catch {
        return json(res, 400, { error: 'Invalid target URL' });
      }
      if (!opts.authorized.includes(origin)) return json(res, 403, { error: `Target ${origin} is not authorized on this server.` });
      if (config.provider === 'anthropic' && PAID_MODES.includes(rest.mode)) {
        const status = liveStatus(opts.env, opts.ledger);
        const reasons = [...status.reasons];
        if (!(config.budgetUsd > 0)) reasons.push('Live runs need a positive budget.');
        if (reasons.length) return json(res, 409, { error: 'Live mode is unavailable. Nothing was started and no mock result was substituted.', reasons });
      }
    }
    if (rest.mode === 'investigate' && !rest.parentId) return json(res, 400, { error: 'Choose the execution to investigate.' });
    if (rest.mode === 'reconcile' && !rest.aiRunId && !rest.deterministicIds?.length) return json(res, 400, { error: 'Choose at least one saved run.' });
    for (const runId of [rest.aiRunId, ...(rest.deterministicIds ?? [])]) {
      if (runId && !(await opts.runs.load(runId)) && !(await store.load(runId))) return json(res, 404, { error: `Saved execution ${runId} was not found.` });
    }
    if (rest.parentId && !(await store.load(rest.parentId))) return json(res, 404, { error: 'The execution to investigate was not found.' });
    if (opts.busy() || active.size > 0) return json(res, 429, { error: 'Another run is in progress. Stop it or wait for it to finish.' });
    return json(res, 202, { id: start({ ...rest, config }) });
  }

  /** Returns false when the path is not one of these routes. */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    const method = req.method ?? 'GET';
    if (p === '/api/hybrid') {
      if (method === 'GET') {
        const saved = new Map((await store.list()).map((r) => [r.id, r]));
        for (const [id, run] of active) if (run.report) saved.set(id, run.report);
        const list = [...saved.values()]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((r) => ({ id: r.id, mode: r.mode, status: r.status, label: r.label, targetUrl: r.targetUrl, account: r.account, createdAt: r.createdAt, costUsd: r.metrics.costUsd, confirmed: r.metrics.confirmedDefects, suspected: r.metrics.suspectedDefects, running: active.has(r.id) }));
        json(res, 200, list);
      } else if (method === 'POST') await begin(req, res);
      else json(res, 405, { error: 'Method not allowed' });
      return true;
    }
    const m = /^\/api\/hybrid\/([a-f0-9-]{36})(?:\/(cancel|export|review|screenshots\/([\w-]+\.png)|candidates\/(C-[a-f0-9]{8})\/promote))?$/.exec(p);
    if (!m) return false;
    const id = m[1]!;
    const sub = m[2];
    if (!sub && method === 'GET') {
      const body = await view(id);
      json(res, body ? 200 : 404, body ?? { error: 'Execution not found' });
    } else if (sub === 'cancel' && method === 'POST') {
      const run = active.get(id);
      if (!run) json(res, 409, { error: 'Execution is not active' });
      else {
        run.controller.abort();
        json(res, 202, { cancelled: true });
      }
    } else if (sub === 'export' && method === 'GET') await exportReport(res, id, url.searchParams.get('format') ?? 'json');
    else if (sub === 'review' && method === 'POST') await review(req, res, id);
    else if (m[3] && method === 'GET') {
      const file = store.screenshotPath(id, m[3]);
      try {
        await stat(file);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' });
        createReadStream(file).pipe(res);
      } catch {
        json(res, 404, { error: 'Screenshot not found' });
      }
    } else if (m[4] && method === 'POST') await promote(req, res, id, m[4]);
    else json(res, 405, { error: 'Method not allowed' });
    return true;
  }

  async function review(req: http.IncomingMessage, res: http.ServerResponse, id: string) {
    const parsed = ReviewSchema.safeParse(await opts.readJson(req));
    if (!parsed.success) return json(res, 400, { error: 'Invalid review', issues: issues(parsed.error) });
    const report = await store.load(id);
    if (!report) return json(res, 404, { error: 'Execution not found' });
    if (active.has(id)) return json(res, 409, { error: 'Review is available after the execution has finished.' });
    const body = parsed.data;
    const known =
      body.target === 'defect'
        ? report.defects.some((d) => d.id === body.id)
        : body.target === 'candidate'
          ? report.candidates.some((c) => c.id === body.id)
          : report.comparisons.some((c) => c.key === body.id);
    if (!known) return json(res, 404, { error: 'No such item in this execution' });
    if (body.action === 'reclassify' && !body.classification) return json(res, 400, { error: 'Choose a classification.' });
    await store.addReview(id, { ...body, at: new Date().toISOString() });
    return json(res, 201, await view(id));
  }

  async function promote(req: http.IncomingMessage, res: http.ServerResponse, id: string, candidateId: string) {
    await opts.readJson(req);
    const report = await store.load(id);
    const candidate = report && reviewedCandidates(report, await store.reviews(id)).find((c) => c.id === candidateId);
    if (!candidate) return json(res, 404, { error: 'No such candidate' });
    if (candidate.approval !== 'approved') return json(res, 409, { error: 'Approve the candidate before promoting it.' });
    if (!candidate.checkId) return json(res, 422, { error: 'No deterministic check covers this candidate; write the test by hand.' });
    const file = await writeRegressionTest(opts.regressionDir, candidate, opts.srcDir);
    return json(res, 201, { file: path.relative(path.dirname(opts.srcDir), file).split(path.sep).join('/'), note: 'Written to disk. It joins the suite only when you commit it.' });
  }

  async function exportReport(res: http.ServerResponse, id: string, format: string) {
    const raw = await load(id);
    if (!raw) return json(res, 404, { error: 'Execution not found' });
    const secrets = [opts.env.TEST_PASSWORD, opts.env.ANTHROPIC_API_KEY, opts.env.SAUCEDEMO_PASSWORD];
    const report = redactReport(raw, secrets);
    const reviews = redactReport(await store.reviews(id), secrets);
    const name = `hybrid-report-${id.slice(0, 8)}`;
    if (format === 'json') return download(res, `${name}.json`, 'application/json', hybridToJson(report, reviews));
    if (format === 'md') return download(res, `${name}.md`, 'text/markdown; charset=utf-8', hybridToMarkdown(report, reviews));
    if (format !== 'html') return json(res, 400, { error: 'format must be json, md or html' });
    const shots: Record<string, string> = {};
    let used = 0;
    const budget = 24 * 1024 * 1024;
    for (const ref of report.defects.flatMap((d) => d.evidence)) {
      const key = `${ref.executionId}/${ref.file}`;
      if (shots[key]) continue;
      const data = await store.image(ref, opts.runs);
      if (data) {
        const approxBytes = Math.floor((data.length * 3) / 4);
        if (used + approxBytes > budget) continue;
        used += approxBytes;
        shots[key] = `data:image/png;base64,${data}`;
      }
    }
    return download(res, `${name}.html`, 'text/html; charset=utf-8', hybridToHtml(report, reviews, shots));
  }

  return {
    handle,
    store,
    activeCount: () => active.size,
    isActive: (id: string) => active.has(id),
    async close() {
      for (const run of active.values()) run.controller.abort();
      await Promise.allSettled([...active.values()].map((r) => r.done));
    },
  };
}

const issues = (e: z.ZodError) => e.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function download(res: http.ServerResponse, filename: string, type: string, body: string) {
  res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store' });
  res.end(body);
}
