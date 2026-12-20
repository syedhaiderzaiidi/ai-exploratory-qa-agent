import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ledgerFromEnv, type UsageLedger } from '../agent/budget.ts';
import { executeHybrid, type HybridDeps } from '../agent/hybrid/orchestrator.ts';
import { HybridStore } from '../agent/hybrid/store.ts';
import { authorizedTargetsFromEnv, normalizeOrigin } from '../agent/policy.ts';
import { AnthropicProvider, liveStatus } from '../agent/providers/anthropic.ts';
import { DeterministicProvider } from '../agent/providers/deterministic.ts';
import type { AgentProvider } from '../agent/providers/types.ts';
import { executeRun, type RunDeps } from '../agent/runner.ts';
import { RunStore } from '../agent/store.ts';
import { appVersion } from '../agent/versions.ts';
import { assessHybrid, assessRun, type ExecutionAssessment } from '../quality/assess.ts';
import { TRUST_SCOPE_NOTICE } from '../quality/gates.ts';
import type { Decision } from '../quality/lifecycle.ts';
import { isAccepted } from '../quality/records.ts';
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
  reproductionScript,
  requirementLookup,
} from '../reports/index.ts';
import { loadEvaluations, loadQualityConfig } from '../server/insights.ts';
import { LimitsSchema, ModeSchema, type Review } from '../shared/hybrid.ts';
import { RunConfigSchema, type RunConfig } from '../shared/schemas.ts';

/**
 * Model Context Protocol (MCP) Server for Syed's Exploratory QA Agent.
 *
 * Implements JSON-RPC 2.0 MCP (protocol 2025-03-26) over both `stdio` and
 * loopback-only `streamable-http` with zero extra runtime dependencies.
 * Every tool enforces the same origin allow-list, spend ledger, and credential
 * redaction as the HTTP server.
 */

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_INFO = {
  name: 'ai-exploratory-qa-agent',
  title: "Syed's Exploratory QA Agent",
  version: appVersion(),
};

export interface McpRuntimeOptions {
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  dashboardPort?: number;
  repoRoot?: string;
  /** Test hooks so unit tests can run without launching browsers or subprocesses. */
  providerFactory?: (config: RunConfig, runId: string, ledger: UsageLedger) => AgentProvider;
  runDeps?: Partial<RunDeps>;
  hybridDeps?: Partial<HybridDeps>;
  ensureDashboard?: (launch: boolean) => Promise<{ ready: boolean; started: boolean; url: string }>;
  pdf?: (html: string) => Promise<Buffer>;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const KEY_RE = /^(run|hybrid):[a-f0-9-]{36}$/;

const ExploreArgs = z.object({
  targetUrl: z.string().url(),
  requirements: z.string().min(5).optional(),
  objectives: z.string().max(4000).optional(),
  gherkin: z.string().max(20_000).optional(),
  provider: z.enum(['deterministic', 'anthropic']).default('deterministic'),
  model: z.string().max(80).optional(),
  maxSteps: z.number().int().min(1).max(150).default(40),
  budgetUsd: z.number().min(0).max(15).default(0),
  allowFormSubmission: z.boolean().default(true),
  checkResponsive: z.boolean().default(true),
  pathPrefixes: z.array(z.string()).default([]),
  label: z.string().max(80).optional(),
  credentials: z.object({ username: z.string().min(1), password: z.string().min(1) }).optional(),
  launchDashboard: z.boolean().default(true),
});

const HybridArgs = z.object({
  mode: ModeSchema.default('verify'),
  targetUrl: z.string().url().optional(),
  requirements: z.string().min(5).optional(),
  objectives: z.string().max(4000).optional(),
  provider: z.enum(['deterministic', 'anthropic']).default('deterministic'),
  maxSteps: z.number().int().min(1).max(150).default(60),
  budgetUsd: z.number().min(0).max(15).default(0),
  aiRunId: z.string().regex(/^[a-f0-9-]{36}$/).optional(),
  deterministicIds: z.array(z.string().regex(/^[a-f0-9-]{36}$/)).max(6).optional(),
  parentId: z.string().regex(/^[a-f0-9-]{36}$/).optional(),
  label: z.string().max(80).optional(),
  appVersion: z.string().max(80).optional(),
  limits: LimitsSchema.partial().optional(),
  credentials: z.object({ username: z.string().min(1), password: z.string().min(1) }).optional(),
  launchDashboard: z.boolean().default(true),
});

const SummaryArgs = z.object({
  executionKey: z.string().regex(KEY_RE).optional(),
});

const ListArgs = z.object({
  limit: z.number().int().min(1).max(100).default(20),
});

const ExportArgs = z.object({
  executionKey: z.string().regex(KEY_RE),
  reportType: z.enum(['executive', 'execution', 'defect', 'jira']).default('executive'),
  format: z.enum(['markdown', 'json', 'html', 'csv', 'pdf']).default('markdown'),
  defectId: z.string().max(120).optional(),
  include: z.enum(['accepted', 'standing']).default('standing'),
  saveToDisk: z.boolean().default(false),
});

const ReproArgs = z.object({
  executionKey: z.string().regex(KEY_RE),
  defectId: z.string().min(1).max(120),
});

const DashboardArgs = z.object({
  executionKey: z.string().regex(KEY_RE).optional(),
  view: z.enum(['overview', 'defects', 'coverage', 'cost', 'history', 'hybrid', 'results']).default('overview'),
  launch: z.boolean().default(true),
});

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'explore_webapp',
    description:
      'Run autonomous exploratory testing against an explicitly authorized web origin using Playwright and deterministic functional, layout, keyboard, and axe-core oracles. Returns trust gates, confirmed/suspected defects, coverage, and a run-scoped dashboard URL.',
    inputSchema: {
      type: 'object',
      required: ['targetUrl'],
      properties: {
        targetUrl: { type: 'string', description: 'Authorized target URL (must match AUTHORIZED_TARGETS).' },
        requirements: { type: 'string', description: 'Business requirements (one per line, e.g. REQ-CART-01: ...). Defaults to demo store requirements for the local demo store.' },
        objectives: { type: 'string', description: 'Optional plain-English focus instructions for the explorer.' },
        gherkin: { type: 'string', description: 'Optional Gherkin scenarios.' },
        provider: { type: 'string', enum: ['deterministic', 'anthropic'], default: 'deterministic' },
        model: { type: 'string', description: 'Optional Claude model id when provider is anthropic.' },
        maxSteps: { type: 'integer', minimum: 1, maximum: 150, default: 40 },
        budgetUsd: { type: 'number', minimum: 0, maximum: 15, default: 0 },
        allowFormSubmission: { type: 'boolean', default: true },
        checkResponsive: { type: 'boolean', default: true },
        pathPrefixes: { type: 'array', items: { type: 'string' }, default: [] },
        label: { type: 'string', description: 'Human-readable label for this run.' },
        credentials: {
          type: 'object',
          properties: { username: { type: 'string' }, password: { type: 'string' } },
          required: ['username', 'password'],
          description: 'Optional test credentials (held in memory only, masked in screenshots and reports).',
        },
        launchDashboard: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'verify_hybrid',
    description:
      'Run the hybrid verification pipeline: independent deterministic Playwright verification (`verify`), AI exploration (`explore`), combined reconciliation + bounded reinvestigation (`hybrid`), offline reconciliation (`reconcile`), or targeted discrepancy investigation (`investigate`).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['verify', 'explore', 'hybrid', 'reconcile', 'investigate'], default: 'verify' },
        targetUrl: { type: 'string', description: 'Authorized target URL (required except for reconcile mode).' },
        requirements: { type: 'string', description: 'Business requirements text.' },
        objectives: { type: 'string', description: 'Optional plain-English focus instructions.' },
        provider: { type: 'string', enum: ['deterministic', 'anthropic'], default: 'deterministic' },
        maxSteps: { type: 'integer', minimum: 1, maximum: 150, default: 60 },
        budgetUsd: { type: 'number', minimum: 0, maximum: 15, default: 0 },
        aiRunId: { type: 'string', description: 'Saved AI run UUID for reconcile mode.' },
        deterministicIds: { type: 'array', items: { type: 'string' }, description: 'Saved run/hybrid UUIDs for reconcile mode.' },
        parentId: { type: 'string', description: 'Parent hybrid execution UUID for investigate mode.' },
        label: { type: 'string' },
        appVersion: { type: 'string' },
        credentials: {
          type: 'object',
          properties: { username: { type: 'string' }, password: { type: 'string' } },
          required: ['username', 'password'],
        },
        launchDashboard: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'get_execution_summary',
    description:
      'Retrieve the V2.2 quality assessment (agent-reliability trust gates, risk-weighted metrics, coverage, defect records, and dashboard URL) for a stored run or hybrid execution. Defaults to the latest execution.',
    inputSchema: {
      type: 'object',
      properties: {
        executionKey: { type: 'string', description: 'Execution key in the form run:<uuid> or hybrid:<uuid>.' },
      },
    },
  },
  {
    name: 'list_executions',
    description: 'List recent stored exploratory runs and hybrid verifications with trust verdicts, defect counts, cost, and run-scoped dashboard links.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
    },
  },
  {
    name: 'export_report',
    description:
      'Export a credential-redacted report (`executive`, `execution`, `defect`, or `jira`) in `markdown`, `json`, `html`, `csv`, or `pdf` format for a stored execution.',
    inputSchema: {
      type: 'object',
      required: ['executionKey'],
      properties: {
        executionKey: { type: 'string', description: 'Execution key (run:<uuid> or hybrid:<uuid>).' },
        reportType: { type: 'string', enum: ['executive', 'execution', 'defect', 'jira'], default: 'executive' },
        format: { type: 'string', enum: ['markdown', 'json', 'html', 'csv', 'pdf'], default: 'markdown' },
        defectId: { type: 'string', description: 'Required when reportType is defect.' },
        include: { type: 'string', enum: ['accepted', 'standing'], default: 'standing' },
        saveToDisk: { type: 'boolean', default: false, description: 'Also write the export file under <DATA_DIR>/exports/.' },
      },
    },
  },
  {
    name: 'generate_reproduction_script',
    description: 'Generate a zero-AI Playwright TypeScript reproduction test (or manual step procedure) for a specific defect in a stored execution.',
    inputSchema: {
      type: 'object',
      required: ['executionKey', 'defectId'],
      properties: {
        executionKey: { type: 'string', description: 'Execution key (run:<uuid> or hybrid:<uuid>).' },
        defectId: { type: 'string', description: 'Defect or finding id (e.g. F-001 or D-1e19c95d).' },
      },
    },
  },
  {
    name: 'get_dashboard_url',
    description:
      "Ensure Syed's Exploratory QA Agent local dashboard is reachable on loopback and return a direct, optionally execution-scoped URL along with authorized targets and live-mode status.",
    inputSchema: {
      type: 'object',
      properties: {
        executionKey: { type: 'string', description: 'Optional run:<uuid> or hybrid:<uuid> to open directly.' },
        view: { type: 'string', enum: ['overview', 'defects', 'coverage', 'cost', 'history', 'hybrid', 'results'], default: 'overview' },
        launch: { type: 'boolean', default: true },
      },
    },
  },
];

const toDecisions = (reviews: Review[]): Record<string, Decision[]> => {
  const out: Record<string, Decision[]> = {};
  for (const r of reviews.filter((x) => x.target === 'defect')) {
    (out[r.id] ??= []).push({ action: r.action, classification: r.classification, note: r.note, at: r.at, openedAt: r.openedAt, duplicateOf: r.duplicateOf });
  }
  return out;
};

async function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(300, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export function createMcpServer(opts: McpRuntimeOptions = {}) {
  const env = opts.env ?? process.env;
  const repoRoot = opts.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const dataDir = opts.dataDir ?? env.DATA_DIR ?? path.join(repoRoot, 'data');
  const dashboardPort = opts.dashboardPort ?? Number(env.PORT || 4300);
  const runs = new RunStore(dataDir);
  const hybrid = new HybridStore(dataDir);
  const ledger = ledgerFromEnv(dataDir, env);
  const authorized = authorizedTargetsFromEnv(env);
  const sandboxOrigins = (env.SANDBOX_TARGETS ?? 'http://127.0.0.1:4310,http://localhost:4310')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(normalizeOrigin);
  const secrets = () => [env.TEST_PASSWORD, env.ANTHROPIC_API_KEY, env.SAUCEDEMO_PASSWORD];

  const dashboardUrlFor = (executionKey?: string, view = 'overview') => {
    const base = `http://127.0.0.1:${dashboardPort}/`;
    const query = executionKey ? `?execution=${encodeURIComponent(executionKey)}` : '';
    return `${base}${query}#${view}`;
  };

  async function ensureDashboard(launch: boolean): Promise<{ ready: boolean; started: boolean; url: string }> {
    if (opts.ensureDashboard) return opts.ensureDashboard(launch);
    const url = `http://127.0.0.1:${dashboardPort}/`;
    if (await portOpen(dashboardPort)) return { ready: true, started: false, url };
    if (!launch || !existsSync(path.join(repoRoot, 'dist', 'web', 'index.html'))) return { ready: false, started: false, url };
    const child = spawn(process.execPath, [path.join(repoRoot, 'scripts', 'start.ts')], {
      cwd: repoRoot,
      env: { ...env, PORT: String(dashboardPort), DATA_DIR: dataDir },
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    for (let i = 0; i < 25; i++) {
      if (await portOpen(dashboardPort)) return { ready: true, started: true, url };
      await new Promise((r) => setTimeout(r, 200));
    }
    return { ready: await portOpen(dashboardPort), started: true, url };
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

  function assertAuthorized(targetUrl: string) {
    const origin = normalizeOrigin(targetUrl);
    if (!authorized.includes(origin)) {
      throw new Error(`Target ${origin} is not in AUTHORIZED_TARGETS (${authorized.join(', ')}).`);
    }
  }

  function assertLiveReady(provider: 'deterministic' | 'anthropic', budgetUsd: number) {
    if (provider !== 'anthropic') return;
    const status = liveStatus(env, ledger);
    const reasons = [...status.reasons];
    if (!(budgetUsd > 0)) reasons.push('Live runs need a positive budgetUsd.');
    if (reasons.length) {
      throw new Error(`Live mode is unavailable. No run was started and no mock result was substituted. Reasons: ${reasons.join(' ')}`);
    }
  }

  async function defaultDemoRequirements(): Promise<string> {
    return readFile(path.join(repoRoot, 'docs', 'demo-store-requirements.md'), 'utf8');
  }

  async function loadAssessment(executionKey?: string): Promise<ExecutionAssessment> {
    const [config, evaluations, runList, hybridList] = await Promise.all([
      loadQualityConfig(dataDir, env),
      loadEvaluations(dataDir),
      runs.list(),
      hybrid.list(),
    ]);
    const evalFor = (id: string) => evaluations.find((e) => e.executionIds.includes(id));

    if (!executionKey) {
      const latestRun = runList[0];
      const latestHybrid = hybridList[0];
      if (!latestRun && !latestHybrid) throw new Error('No stored executions were found.');
      const pickHybrid = latestHybrid && (!latestRun || latestHybrid.createdAt >= latestRun.startedAt);
      executionKey = pickHybrid ? `hybrid:${latestHybrid.id}` : `run:${latestRun!.id}`;
    }

    const [kind, id] = executionKey.split(':') as ['run' | 'hybrid', string];
    if (kind === 'run') {
      const report = await runs.load(id);
      if (!report) throw new Error(`Run ${id} was not found.`);
      return assessRun(report, { config: config.config, decisions: toDecisions(await runs.reviews<Review>(id)), evaluation: evalFor(id) });
    }
    const report = await hybrid.load(id);
    if (!report) throw new Error(`Hybrid execution ${id} was not found.`);
    const runMap = new Map(runList.map((r) => [r.id, r]));
    const aiSource = report.sources.find((s) => s.role === 'ai');
    const aiRun = aiSource ? runMap.get(aiSource.executionId) : undefined;
    return assessHybrid(report, {
      config: config.config,
      decisions: toDecisions(await hybrid.reviews(id)),
      evaluation: evalFor(id) ?? evaluations.find((e) => report.sources.some((s) => e.executionIds.includes(s.executionId))),
      browserOf: (eid) => runMap.get(eid)?.environment?.browser,
      agent: { model: aiRun?.provider.model ?? null, provider: aiRun?.provider.id ?? null, version: aiRun?.environment?.app ?? null },
    });
  }

  function compactAssessment(a: ExecutionAssessment, dash?: { ready: boolean; started: boolean }) {
    return redactReport(
      {
        executionKey: a.summary.key,
        id: a.summary.id,
        kind: a.summary.kind,
        label: a.summary.label,
        targetUrl: a.summary.targetUrl,
        status: a.summary.status,
        provider: a.summary.provider,
        basis: a.basis,
        trust: {
          result: a.trust.result,
          summary: a.trust.summary,
          failedCritical: a.trust.failedCritical,
          notice: TRUST_SCOPE_NOTICE,
        },
        metrics: {
          defectsTotal: a.summary.defects.total,
          acceptedDefects: a.summary.defects.accepted,
          awaitingReview: a.summary.defects.awaitingReview,
          coveragePct: a.summary.coveragePct,
          criticalCoverage: a.summary.criticalCoverage,
          costUsd: a.summary.usage.costUsd,
          durationMs: a.summary.durationMs,
        },
        topFindings: a.records.slice(0, 10).map((r) => ({
          id: r.id,
          title: r.title,
          kind: r.kind,
          severity: r.severity ?? 'unrecorded',
          state: r.state,
          discovery: r.discovery,
          requirementId: r.requirementId ?? null,
        })),
        dashboardUrl: dashboardUrlFor(a.summary.key, 'overview'),
        ...(dash ? { dashboardReady: dash.ready, dashboardStarted: dash.started } : {}),
      },
      secrets(),
    );
  }

  async function callTool(name: string, rawArgs: unknown): Promise<{ content: Array<{ type: 'text'; text: string }>; structuredContent?: unknown; isError?: boolean }> {
    const ok = (payload: unknown) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    });
    const fail = (message: string) => ({
      isError: true,
      content: [{ type: 'text' as const, text: message }],
    });

    try {
      if (name === 'explore_webapp') {
        const args = ExploreArgs.parse(rawArgs ?? {});
        assertAuthorized(args.targetUrl);
        assertLiveReady(args.provider, args.budgetUsd);
        const reqText = args.requirements ?? (await defaultDemoRequirements());
        const config = RunConfigSchema.parse({
          targetUrl: args.targetUrl,
          requirements: reqText,
          objectives: args.objectives,
          gherkin: args.gherkin,
          provider: args.provider,
          model: args.model,
          maxSteps: args.maxSteps,
          budgetUsd: args.budgetUsd,
          label: args.label,
          credentials: args.credentials,
          scope: {
            pathPrefixes: args.pathPrefixes,
            allowFormSubmission: args.allowFormSubmission,
            checkResponsive: args.checkResponsive,
          },
        });
        const id = randomUUID();
        const report = await executeRun(id, config, {
          provider: buildProvider(config, id),
          authorizedTargets: authorized,
          sandboxOrigins,
          artifactsDir: runs.artifactsDir(id),
          ...opts.runDeps,
        });
        await runs.save(report);
        const dash = await ensureDashboard(args.launchDashboard);
        const assessment = await loadAssessment(`run:${id}`);
        return ok(compactAssessment(assessment, dash));
      }

      if (name === 'verify_hybrid') {
        const args = HybridArgs.parse(rawArgs ?? {});
        let config: RunConfig | undefined;
        if (args.mode !== 'reconcile') {
          if (!args.targetUrl) throw new Error(`Mode "${args.mode}" requires targetUrl.`);
          assertAuthorized(args.targetUrl);
          if (args.mode !== 'verify') assertLiveReady(args.provider, args.budgetUsd);
          const reqText = args.requirements ?? (await defaultDemoRequirements());
          config = RunConfigSchema.parse({
            targetUrl: args.targetUrl,
            requirements: reqText,
            objectives: args.objectives,
            provider: args.provider,
            maxSteps: args.maxSteps,
            budgetUsd: args.mode === 'verify' ? 0 : args.budgetUsd,
            label: args.label,
            credentials: args.credentials,
            scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: true },
          });
        }
        const id = randomUUID();
        const paidMode = ['explore', 'hybrid', 'investigate'].includes(args.mode);
        const live = config?.provider === 'anthropic' && paidMode;
        const report = await executeHybrid(
          id,
          {
            mode: args.mode,
            config,
            limits: args.limits,
            label: args.label,
            appVersion: args.appVersion,
            aiRunId: args.aiRunId,
            deterministicIds: args.deterministicIds,
            parentId: args.parentId,
          },
          {
            runs,
            store: hybrid,
            authorizedTargets: authorized,
            sandboxOrigins,
            explorer: paidMode && config ? (runId, cfg) => buildProvider(cfg, runId) : undefined,
            investigator: live ? (runId, _budget, cfg) => buildProvider(cfg, runId) : undefined,
            committedUsd: (runId) => ledger.committedUsd(runId),
            ...opts.hybridDeps,
          },
        );
        await hybrid.save(report);
        const dash = await ensureDashboard(args.launchDashboard);
        const assessment = await loadAssessment(`hybrid:${id}`);
        return ok(compactAssessment(assessment, dash));
      }

      if (name === 'get_execution_summary') {
        const args = SummaryArgs.parse(rawArgs ?? {});
        const assessment = await loadAssessment(args.executionKey);
        return ok(compactAssessment(assessment));
      }

      if (name === 'list_executions') {
        const args = ListArgs.parse(rawArgs ?? {});
        const [config, evaluations, runList, hybridList] = await Promise.all([
          loadQualityConfig(dataDir, env),
          loadEvaluations(dataDir),
          runs.list(),
          hybrid.list(),
        ]);
        const evalFor = (id: string) => evaluations.find((e) => e.executionIds.includes(id));
        const assessments: ExecutionAssessment[] = [];
        for (const r of runList) assessments.push(assessRun(r, { config: config.config, decisions: toDecisions(await runs.reviews<Review>(r.id)), evaluation: evalFor(r.id) }));
        for (const h of hybridList) assessments.push(assessHybrid(h, { config: config.config, decisions: toDecisions(await hybrid.reviews(h.id)), evaluation: evalFor(h.id) }));
        assessments.sort((a, b) => b.summary.startedAt.localeCompare(a.summary.startedAt));
        return ok({
          total: assessments.length,
          executions: assessments.slice(0, args.limit).map((a) => ({
            executionKey: a.summary.key,
            label: a.summary.label,
            targetUrl: a.summary.targetUrl,
            status: a.summary.status,
            startedAt: a.summary.startedAt,
            trust: a.trust.result,
            defectsTotal: a.summary.defects.total,
            acceptedDefects: a.summary.defects.accepted,
            costUsd: a.summary.usage.costUsd,
            dashboardUrl: dashboardUrlFor(a.summary.key, 'overview'),
          })),
        });
      }

      if (name === 'export_report') {
        const args = ExportArgs.parse(rawArgs ?? {});
        const a = await loadAssessment(args.executionKey);
        const generatedAt = new Date().toISOString();
        const sec = secrets();
        let content: string | Buffer;
        let ext: string;

        if (args.reportType === 'jira') {
          const lookup = requirementLookup(a);
          const records = a.records.filter((r) => (args.include === 'accepted' ? isAccepted(r) : r.state !== 'rejected' && r.state !== 'duplicate'));
          const reports = redactReport(records.map((r) => buildDefectReport(r, { generatedAt, requirementText: lookup })), sec);
          content = jiraCsv(reports);
          ext = 'csv';
        } else if (args.reportType === 'defect') {
          if (!args.defectId) throw new Error('defectId is required when reportType is "defect".');
          const rec = a.records.find((r) => r.id === args.defectId);
          if (!rec) throw new Error(`Defect ${args.defectId} was not found in ${args.executionKey}.`);
          const rep = redactReport(buildDefectReport(rec, { generatedAt, requirementText: requirementLookup(a) }), sec);
          if (args.format === 'json') {
            content = JSON.stringify(rep, null, 2);
            ext = 'json';
          } else if (args.format === 'markdown') {
            content = defectMarkdown(rep);
            ext = 'md';
          } else if (args.format === 'html') {
            content = renderDefectHtml(rep);
            ext = 'html';
          } else if (args.format === 'pdf') {
            content = await (opts.pdf ?? htmlToPdf)(renderDefectHtml(rep));
            ext = 'pdf';
          } else {
            throw new Error(`Unsupported format "${args.format}" for defect report.`);
          }
        } else if (args.reportType === 'execution') {
          const rep = redactReport(buildExecutionReport(a, TRUST_SCOPE_NOTICE, generatedAt), sec);
          if (args.format === 'json') {
            content = JSON.stringify(rep, null, 2);
            ext = 'json';
          } else if (args.format === 'markdown') {
            content = executionMarkdown(rep);
            ext = 'md';
          } else if (args.format === 'html') {
            content = renderExecutionHtml(rep);
            ext = 'html';
          } else if (args.format === 'pdf') {
            content = await (opts.pdf ?? htmlToPdf)(renderExecutionHtml(rep));
            ext = 'pdf';
          } else {
            throw new Error(`Unsupported format "${args.format}" for execution report.`);
          }
        } else {
          const rep = redactReport(buildExecutiveReport(a, TRUST_SCOPE_NOTICE, generatedAt), sec);
          if (args.format === 'json') {
            content = JSON.stringify(rep, null, 2);
            ext = 'json';
          } else if (args.format === 'markdown') {
            content = executiveMarkdown(rep);
            ext = 'md';
          } else if (args.format === 'html') {
            content = renderExecutiveHtml(rep);
            ext = 'html';
          } else if (args.format === 'pdf') {
            content = await (opts.pdf ?? htmlToPdf)(renderExecutiveHtml(rep));
            ext = 'pdf';
          } else {
            throw new Error(`Unsupported format "${args.format}" for executive report.`);
          }
        }

        let savedPath: string | null = null;
        if (args.saveToDisk || ext === 'pdf') {
          const exportsDir = path.join(dataDir, 'exports');
          await mkdir(exportsDir, { recursive: true });
          const safeStem = `${args.reportType}-${a.summary.id.slice(0, 8)}${args.defectId ? `-${args.defectId}` : ''}`.replace(/[^A-Za-z0-9_.-]+/g, '_');
          savedPath = path.join(exportsDir, `${safeStem}.${ext}`);
          await writeFile(savedPath, content);
        }

        return ok({
          executionKey: args.executionKey,
          reportType: args.reportType,
          format: ext,
          savedPath,
          bytes: Buffer.byteLength(content),
          content: typeof content === 'string' ? content : undefined,
          dashboardUrl: dashboardUrlFor(args.executionKey, 'overview'),
        });
      }

      if (name === 'generate_reproduction_script') {
        const args = ReproArgs.parse(rawArgs ?? {});
        const a = await loadAssessment(args.executionKey);
        const rec = a.records.find((r) => r.id === args.defectId);
        if (!rec) throw new Error(`Defect ${args.defectId} was not found in ${args.executionKey}.`);
        const generated = redactReport(reproductionScript(rec, requirementLookup(a)), secrets());
        return ok({ executionKey: args.executionKey, defectId: rec.id, ...generated });
      }

      if (name === 'get_dashboard_url') {
        const args = DashboardArgs.parse(rawArgs ?? {});
        const dash = await ensureDashboard(args.launch);
        const live = liveStatus(env, ledger);
        return ok({
          dashboardUrl: dashboardUrlFor(args.executionKey, args.view),
          dashboardReady: dash.ready,
          dashboardStarted: dash.started,
          authorizedTargets: authorized,
          liveMode: live,
        });
      }

      return fail(`Unknown tool: ${name}`);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  }

  /** Handle a single JSON-RPC 2.0 MCP message; returns null for notifications. */
  async function handleRpc(msg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') return null;
    const id = msg.id ?? null;
    if (msg.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: MCP_SERVER_INFO,
        },
      };
    }
    if (msg.method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (msg.method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    if (msg.method === 'tools/call') {
      const params = msg.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      if (!toolName) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name' } };
      return { jsonrpc: '2.0', id, result: await callTool(toolName, params.arguments) };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }

  /** Serve newline-delimited JSON-RPC 2.0 over stdin/stdout (default MCP transport). */
  function startStdio(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout) {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    let queue = Promise.resolve();
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      queue = queue.then(async () => {
        let parsed: JsonRpcRequest;
        try {
          parsed = JSON.parse(trimmed) as JsonRpcRequest;
        } catch {
          output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
          return;
        }
        const reply = await handleRpc(parsed);
        if (reply) output.write(`${JSON.stringify(reply)}\n`);
      });
    });
    return rl;
  }

  /** Serve MCP over loopback-only Streamable HTTP (`POST /mcp`, `GET /health`). */
  function createHttpServer() {
    return http.createServer(async (req, res) => {
      const host = (req.headers.host ?? '').toLowerCase();
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
        res.writeHead(421, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unexpected Host header' }));
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, server: MCP_SERVER_INFO }));
        return;
      }
      if (url.pathname !== '/mcp' || req.method !== 'POST') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'POST /mcp expected' }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > 512 * 1024) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload too large' }));
          return;
        }
        chunks.push(c as Buffer);
      }
      let body: JsonRpcRequest;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRpcRequest;
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }
      const reply = await handleRpc(body);
      if (!reply) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(reply));
    });
  }

  return { handleRpc, callTool, startStdio, createHttpServer };
}
