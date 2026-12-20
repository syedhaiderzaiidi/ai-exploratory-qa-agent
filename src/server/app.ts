import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { RunConfigSchema, type RunConfig, type RunEvent, type RunReport } from '../shared/schemas.ts';
import { executeRun, type RunDeps } from '../agent/runner.ts';
import { RunStore } from '../agent/store.ts';
import { toHtml, toJson, toMarkdown } from '../agent/reporting.ts';
import { redactReport } from '../reports/redact.ts';
import { DeterministicProvider } from '../agent/providers/deterministic.ts';
import { AnthropicProvider, liveStatus } from '../agent/providers/anthropic.ts';
import { ledgerFromEnv, type UsageLedger } from '../agent/budget.ts';
import { normalizeOrigin } from '../agent/policy.ts';
import { PRICING_SOURCE } from '../agent/pricing.ts';
import type { AgentProvider } from '../agent/providers/types.ts';
import type { HybridDeps } from '../agent/hybrid/orchestrator.ts';
import { hybridRoutes } from './hybrid.ts';
import { insightsRoutes } from './insights.ts';

export interface AppOptions {
  dataDir: string;
  authorizedTargets: string[];
  sandboxOrigins?: string[];
  webDir?: string;
  env?: NodeJS.ProcessEnv;
  maxConcurrentRuns?: number;
  /** Extra origins allowed to call the API (e.g. the Vite dev server). */
  devOrigins?: string[];
  /** Test hook: replace provider construction. */
  providerFactory?: (config: RunConfig, runId: string, ledger: UsageLedger) => AgentProvider;
  runDeps?: Partial<RunDeps>;
  demoRequirements?: string;
  /** Where approved regression tests are written. */
  regressionDir?: string;
  /** Test hook: replace parts of the hybrid engine. */
  hybridDeps?: Partial<HybridDeps>;
}

interface ActiveRun {
  controller: AbortController;
  report: RunReport | null;
  events: RunEvent[];
  listeners: Set<http.ServerResponse>;
  done: Promise<void>;
}

const MAX_BODY = 256 * 1024;

export function createApp(opts: AppOptions) {
  const env = opts.env ?? process.env;
  const store = new RunStore(opts.dataDir);
  const ledger = ledgerFromEnv(opts.dataDir, env);
  const active = new Map<string, ActiveRun>();
  const maxConcurrent = opts.maxConcurrentRuns ?? 1;
  const authorized = opts.authorizedTargets.map(normalizeOrigin);

  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const hybrid = hybridRoutes({
    dataDir: opts.dataDir,
    runs: store,
    ledger,
    env,
    authorized,
    sandboxOrigins: opts.sandboxOrigins,
    regressionDir: opts.regressionDir ?? path.resolve(srcDir, '../tests/regression'),
    srcDir,
    buildProvider: (config, runId) => buildProvider(config, runId),
    busy: () => active.size >= maxConcurrent,
    deps: opts.hybridDeps,
    readJson: (req) => readJson(req),
  });

  const insights = insightsRoutes({
    dataDir: opts.dataDir,
    runs: store,
    hybrid: hybrid.store,
    env,
    readJson: (req) => readJson(req),
    isActive: (id) => active.has(id) || hybrid.isActive(id),
  });

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) json(res, 500, { error: 'Internal error' });
      else res.end();
      console.error('[server] request failed:', (err as Error).message);
    });
  });

  function securityHeaders(res: http.ServerResponse) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
  }

  function hostAllowed(req: http.IncomingMessage): boolean {
    const host = (req.headers.host ?? '').toLowerCase();
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
  }

  function originAllowed(req: http.IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true; // non-browser clients (curl, tests)
    const host = (req.headers.host ?? '').toLowerCase();
    if (origin.toLowerCase() === `http://${host}`) return true;
    return (opts.devOrigins ?? []).includes(origin);
  }

  async function readJson(req: http.IncomingMessage): Promise<unknown> {
    const ct = req.headers['content-type'] ?? '';
    if (!ct.startsWith('application/json')) throw new HttpError(415, 'Content-Type must be application/json');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) throw new HttpError(413, 'Request body too large');
      chunks.push(c as Buffer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      throw new HttpError(400, 'Malformed JSON');
    }
  }

  function publish(run: ActiveRun, evt: RunEvent) {
    run.events.push(evt);
    if (run.events.length > 2000) run.events.splice(0, run.events.length - 2000);
    const line = `data: ${JSON.stringify(evt)}\n\n`;
    for (const l of run.listeners) l.write(line);
  }

  function buildProvider(config: RunConfig, runId: string): AgentProvider {
    if (opts.providerFactory) return opts.providerFactory(config, runId, ledger);
    if (config.provider === 'deterministic') return new DeterministicProvider();
    return new AnthropicProvider({
      apiKey: env.ANTHROPIC_API_KEY,
      model: config.model || env.ANTHROPIC_MODEL,
      ledger,
      runId,
      runBudgetUsd: config.budgetUsd,
      strategy: config.strategy,
    });
  }

  async function startRun(config: RunConfig): Promise<string> {
    const id = randomUUID();
    const provider = buildProvider(config, id);
    const controller = new AbortController();
    const run: ActiveRun = { controller, report: null, events: [], listeners: new Set(), done: Promise.resolve() };
    active.set(id, run);
    let lastSave = 0;
    run.done = (async () => {
      try {
        const report = await executeRun(id, config, {
          provider,
          authorizedTargets: authorized,
          sandboxOrigins: opts.sandboxOrigins,
          artifactsDir: store.artifactsDir(id),
          signal: controller.signal,
          ...opts.runDeps,
          onEvent: (e) => publish(run, e),
          onUpdate: (r) => {
            run.report = r;
            // Persist progress at most every 2 s so a crash leaves an "interrupted" record.
            if (Date.now() - lastSave > 2000) {
              lastSave = Date.now();
              void store.save(r).catch(() => {});
            }
          },
        });
        run.report = report;
        await store.save(report);
        publish(run, { runId: id, type: 'status', at: new Date().toISOString(), message: `Run ${report.status}`, data: { status: report.status } });
      } catch (err) {
        publish(run, { runId: id, type: 'status', at: new Date().toISOString(), message: `Run failed: ${(err as Error).message}`, data: { status: 'failed' } });
      } finally {
        for (const l of run.listeners) l.end();
        active.delete(id);
      }
    })();
    return id;
  }

  async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) {
    if (!opts.webDir) return json(res, 404, { error: 'Dashboard not built. Run npm run build.' });
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return json(res, 400, { error: 'Bad path' });
    }
    const root = path.resolve(opts.webDir);
    let file = path.resolve(root, `.${decoded}`);
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) return json(res, 400, { error: 'Bad path' });
    try {
      if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
    } catch {
      file = path.join(root, 'index.html'); // SPA fallback
    }
    try {
      await stat(file);
    } catch {
      return json(res, 404, { error: 'Dashboard not built. Run npm run build.' });
    }
    const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    securityHeaders(res);
    if (!hostAllowed(req)) return json(res, 421, { error: 'Unexpected Host header' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname;
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD' && !originAllowed(req)) return json(res, 403, { error: 'Cross-origin request refused' });

    try {
      if (p === '/api/health') return json(res, 200, { ok: true });
      if (p === '/api/config' && method === 'GET') {
        return json(res, 200, {
          authorizedTargets: authorized,
          sandboxOrigins: opts.sandboxOrigins ?? [],
          defaults: { maxSteps: 20, budgetUsd: 0, provider: 'deterministic' },
          live: liveStatus(env, ledger),
          pricing: PRICING_SOURCE,
          demoRequirements: opts.demoRequirements ?? '',
        });
      }
      if (p === '/api/usage' && method === 'GET') {
        const runs = await store.list();
        return json(res, 200, {
          live: {
            actualUsd: round(ledger.actualUsd()),
            committedUsd: round(ledger.committedUsd()),
            remainingAggregateUsd: round(ledger.remainingAggregateUsd()),
            aggregateCapUsd: ledger.limits.aggregateCapUsd,
            requests: ledger.entries().length,
          },
          deterministicRuns: runs.filter((r) => r.usage.mock).length,
          liveRuns: runs.filter((r) => !r.usage.mock).length,
          pricing: PRICING_SOURCE,
        });
      }
      if (p === '/api/runs' && method === 'GET') {
        const saved = await store.list();
        const merged = new Map(saved.map((r) => [r.id, r]));
        for (const [id, run] of active) if (run.report) merged.set(id, run.report);
        const list = [...merged.values()]
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
          .map((r) => {
            const { steps, checks: _checks, findings, requirements: _requirements, plan: _plan, ...rest } = r;
            return { ...rest, stepCount: steps.length, findingCounts: countBy(findings.map((f) => f.classification)) };
          });
        return json(res, 200, list);
      }
      if (p === '/api/runs' && method === 'POST') {
        const body = await readJson(req);
        const parsed = RunConfigSchema.safeParse(body);
        if (!parsed.success) return json(res, 400, { error: 'Invalid run configuration', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
        const config = parsed.data;
        let origin: string;
        try {
          origin = normalizeOrigin(config.targetUrl);
        } catch {
          return json(res, 400, { error: 'Invalid target URL' });
        }
        if (!authorized.includes(origin)) {
          return json(res, 403, { error: `Target ${origin} is not authorized on this server.`, authorizedTargets: authorized });
        }
        if (config.provider === 'anthropic') {
          const status = liveStatus(env, ledger);
          const reasons = [...status.reasons];
          if (!(config.budgetUsd > 0)) reasons.push('Live runs need a positive budget.');
          if (reasons.length) return json(res, 409, { error: 'Live mode is unavailable. No run was started and no mock result was substituted.', reasons });
        }
        if (active.size >= maxConcurrent || hybrid.activeCount() > 0) return json(res, 429, { error: 'Another run is in progress. Stop it or wait for it to finish.' });
        const id = await startRun(config);
        return json(res, 202, { id });
      }
      const m = /^\/api\/runs\/([a-f0-9-]{36})(?:\/(cancel|events|export|screenshots\/([\w-]+\.png)))?$/.exec(p);
      if (m) {
        const id = m[1]!;
        const sub = m[2];
        const run = active.get(id);
        if (!sub && method === 'GET') {
          const report = run?.report ?? (await store.load(id));
          return report ? json(res, 200, report) : json(res, 404, { error: 'Run not found' });
        }
        if (sub === 'cancel' && method === 'POST') {
          if (!run) return json(res, 409, { error: 'Run is not active' });
          run.controller.abort();
          return json(res, 202, { cancelled: true });
        }
        if (sub === 'events' && method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
          if (!run) {
            const saved = await store.load(id);
            res.end(`data: ${JSON.stringify({ runId: id, type: 'status', at: new Date().toISOString(), message: saved ? `Run ${saved.status}` : 'Run not found', data: { status: saved?.status ?? 'unknown' } })}\n\n`);
            return;
          }
          for (const e of run.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
          run.listeners.add(res);
          req.on('close', () => run.listeners.delete(res));
          return;
        }
        if (sub === 'export' && method === 'GET') {
          const raw = run?.report ?? (await store.load(id));
          if (!raw) return json(res, 404, { error: 'Run not found' });
          const format = z.enum(['json', 'md', 'html']).safeParse(url.searchParams.get('format') ?? 'json');
          if (!format.success) return json(res, 400, { error: 'format must be json, md or html' });
          const report = redactReport(raw, [env.TEST_PASSWORD, env.ANTHROPIC_API_KEY, env.SAUCEDEMO_PASSWORD]);
          const name = `qa-report-${id.slice(0, 8)}`;
          if (format.data === 'json') return download(res, `${name}.json`, 'application/json', toJson(report));
          if (format.data === 'md') return download(res, `${name}.md`, 'text/markdown; charset=utf-8', toMarkdown(report));
          const shots: Record<string, string> = {};
          let used = 0;
          const budget = 24 * 1024 * 1024;
          const names = report.findings.flatMap((f) => [f.screenshot, ...(f.evidence ?? []).flatMap((e) => [e.before, e.after])]);
          for (const file of new Set(names.filter((x): x is string => !!x))) {
            try {
              const bytes = await readFile(store.screenshotPath(id, file));
              if (used + bytes.length > budget) continue;
              used += bytes.length;
              shots[file] = `data:image/png;base64,${bytes.toString('base64')}`;
            } catch {
              /* missing screenshot */
            }
          }
          return download(res, `${name}.html`, 'text/html; charset=utf-8', toHtml(report, shots));
        }
        if (m[3] && method === 'GET') {
          try {
            const file = store.screenshotPath(id, m[3]);
            await stat(file);
            res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' });
            createReadStream(file).pipe(res);
          } catch {
            json(res, 404, { error: 'Screenshot not found' });
          }
          return;
        }
        return json(res, 405, { error: 'Method not allowed' });
      }
      if (await hybrid.handle(req, res, url)) return;
      if (await insights.handle(req, res, url)) return;
      if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
      if (method === 'GET' || method === 'HEAD') return serveStatic(req, res, p);
      return json(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      if (err instanceof HttpError) return json(res, err.status, { error: err.message });
      throw err;
    }
  }

  return {
    server,
    store,
    ledger,
    async listen(port: number): Promise<string> {
      await store.markInterrupted();
      await hybrid.store.markInterrupted();
      await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
      const addr = server.address();
      return `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : port}`;
    },
    async close(): Promise<void> {
      for (const run of active.values()) run.controller.abort();
      await hybrid.close();
      await Promise.allSettled([...active.values()].map((r) => r.done));
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
    activeRuns: () => active.size + hybrid.activeCount(),
    hybridStore: hybrid.store,
  };
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function download(res: http.ServerResponse, filename: string, type: string, body: string) {
  res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store' });
  res.end(body);
}

function countBy(xs: string[]): Record<string, number> {
  const o: Record<string, number> = {};
  for (const x of xs) o[x] = (o[x] ?? 0) + 1;
  return o;
}

function round(n: number) {
  return Math.round(n * 10000) / 10000;
}
