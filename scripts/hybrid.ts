/**
 * Command line for hybrid verification.
 *
 *   npm run hybrid -- verify      --target <url> --requirements <file>
 *   npm run hybrid -- reconcile   --ai <runId> --deterministic <runId>[,<id>]
 *   npm run hybrid -- hybrid      --target <url> --requirements <file> [--provider anthropic --budget 2]
 *   npm run hybrid -- explore     (same options)
 *   npm run hybrid -- investigate --parent <executionId> --target <url> --requirements <file>
 *
 * Only `--provider anthropic` can spend money, and only with a budget and live
 * mode enabled. Test credentials are read from TEST_USERNAME and TEST_PASSWORD.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ledgerFromEnv } from '../src/agent/budget.ts';
import { executeHybrid } from '../src/agent/hybrid/orchestrator.ts';
import { hybridToHtml, hybridToJson, hybridToMarkdown } from '../src/agent/hybrid/report.ts';
import { reviewQueue } from '../src/agent/hybrid/review.ts';
import { HybridStore } from '../src/agent/hybrid/store.ts';
import { authorizedTargetsFromEnv, DEFAULT_AUTHORIZED_TARGETS } from '../src/agent/policy.ts';
import { AnthropicProvider, liveStatus } from '../src/agent/providers/anthropic.ts';
import { DeterministicProvider } from '../src/agent/providers/deterministic.ts';
import { RunStore } from '../src/agent/store.ts';
import { loadDotEnv } from '../src/server/main.ts';
import { ModeSchema } from '../src/shared/hybrid.ts';
import { RunConfigSchema, type RunConfig } from '../src/shared/schemas.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    target: { type: 'string' },
    requirements: { type: 'string' },
    account: { type: 'string' },
    role: { type: 'string' },
    provider: { type: 'string', default: 'deterministic' },
    budget: { type: 'string', default: '0' },
    steps: { type: 'string', default: '60' },
    ai: { type: 'string' },
    deterministic: { type: 'string' },
    parent: { type: 'string' },
    'app-version': { type: 'string' },
    'max-minutes': { type: 'string' },
    label: { type: 'string' },
    data: { type: 'string' },
  },
});

const mode = ModeSchema.parse(positionals[0]);
// An empty DATA_DIR in .env means the default, as it does for the server.
const dataDir = values.data || process.env.DATA_DIR || path.join(root, 'data');
const runs = new RunStore(dataDir);
const store = new HybridStore(dataDir);
const ledger = ledgerFromEnv(dataDir);

/** A requirements file is plain text, or markdown with one ```text block. */
function requirementsText(file: string): string {
  const raw = readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n');
  return (/```text\n([\s\S]*?)```/.exec(raw)?.[1] ?? raw).trim();
}

let config: RunConfig | undefined;
if (mode !== 'reconcile') {
  if (!values.target || !values.requirements) throw new Error('--target and --requirements are required.');
  const username = process.env.TEST_USERNAME;
  const password = process.env.TEST_PASSWORD;
  config = RunConfigSchema.parse({
    targetUrl: values.target,
    requirements: requirementsText(values.requirements),
    credentials: username && password ? { username, password } : undefined,
    account: values.account ? { alias: values.account, role: values.role ?? 'not specified' } : undefined,
    provider: values.provider,
    budgetUsd: Number(values.budget),
    maxSteps: Number(values.steps),
  });
  if (config.provider === 'anthropic' && mode !== 'verify') {
    const status = liveStatus(process.env, ledger);
    if (!status.available || !(config.budgetUsd > 0)) throw new Error(`Live mode is unavailable: ${status.reasons.join(' ') || 'set --budget above 0.'}`);
    console.log(`This spends API credit: up to $${config.budgetUsd.toFixed(2)} with ${status.model}; $${status.remainingAggregateUsd.toFixed(2)} of the aggregate cap remains.`);
  }
}

const abort = new AbortController();
process.on('SIGINT', () => abort.abort());

const live = config?.provider === 'anthropic';
const provider = (runId: string, c: RunConfig) =>
  c.provider === 'anthropic'
    ? new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY, model: c.model || process.env.ANTHROPIC_MODEL, ledger, runId, runBudgetUsd: c.budgetUsd, strategy: c.strategy })
    : new DeterministicProvider();

const report = await executeHybrid(
  randomUUID(),
  {
    mode,
    config,
    label: values.label,
    appVersion: values['app-version'],
    aiRunId: values.ai,
    deterministicIds: values.deterministic?.split(','),
    parentId: values.parent,
    limits: values['max-minutes'] ? { maxDurationMs: Number(values['max-minutes']) * 60_000 } : undefined,
  },
  {
    runs,
    store,
    authorizedTargets: authorizedTargetsFromEnv(),
    sandboxOrigins: process.env.SANDBOX_TARGETS ? process.env.SANDBOX_TARGETS.split(',').map((x) => x.trim()) : DEFAULT_AUTHORIZED_TARGETS,
    explorer: config && mode !== 'verify' ? provider : undefined,
    investigator: live && mode !== 'verify' ? (runId, _budget, c) => provider(runId, c) : undefined,
    committedUsd: (runId) => ledger.committedUsd(runId),
    signal: abort.signal,
    onEvent: (m) => console.log(`  ${m}`),
  },
);

const dir = store.dir(report.id);
const shots: Record<string, string> = {};
for (const ref of report.defects.flatMap((d) => d.evidence)) {
  const data = await store.image(ref, runs);
  if (data) shots[`${ref.executionId}/${ref.file}`] = `data:image/png;base64,${data}`;
}
await writeFile(path.join(dir, 'report.md'), hybridToMarkdown(report), 'utf8');
await writeFile(path.join(dir, 'report.html'), hybridToHtml(report, [], shots), 'utf8');
await writeFile(path.join(dir, 'export.json'), hybridToJson(report), 'utf8');

console.log(`\n${report.status}: ${report.stopReason}`);
console.log(`Confirmed ${report.metrics.confirmedDefects}, suspected ${report.metrics.suspectedDefects}, discrepancies ${report.metrics.discrepancies} (${report.metrics.remaining} open), API cost $${report.metrics.costUsd.toFixed(4)}.`);
for (const d of report.defects) console.log(`  [${d.status}] ${d.title} (${d.discovery}${d.path ? `, ${d.path}` : ''})`);
console.log(`Awaiting review: ${reviewQueue(report, []).length}. Reports: ${path.relative(root, dir)}`);
process.exitCode = report.status === 'completed' ? 0 : 1;
