/**
 * Guided regression from a written test suite, in a browser you sign in to yourself.
 *
 *   node scripts/regression.ts --config <file.json> --suite <file.md> --dry-run     no browser, no spend
 *   node scripts/regression.ts --config <file.json> --suite <file.md> --preflight   sign in, check the guard, no spend
 *   node scripts/regression.ts --config <file.json> --suite <file.md>               full run (asks you to type START)
 *
 *   --only TC-001,TC-002   run part of the suite
 *   --data <dir>           where results and the usage ledger live (default: data/)
 *
 * No username or password is ever read. See REGRESSION-MODE.md.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ledgerFromEnv } from '../src/agent/budget.ts';
import { authorizedTargetsFromEnv, TargetPolicy } from '../src/agent/policy.ts';
import { AnthropicProvider, liveStatus } from '../src/agent/providers/anthropic.ts';
import { RegressionConfigSchema } from '../src/agent/regression/config.ts';
import { AnthropicCaseProvider } from '../src/agent/regression/provider.ts';
import { runRegression } from '../src/agent/regression/runner.ts';
import { RegressionStore } from '../src/agent/regression/store.ts';
import { parseSuite } from '../src/agent/regression/suite.ts';
import { writeReports } from '../src/agent/regression/write.ts';
import { loadDotEnv } from '../src/server/main.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv();

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    suite: { type: 'string' },
    only: { type: 'string' },
    data: { type: 'string' },
    preflight: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});
if (!values.config || !values.suite) {
  console.error('Usage: node scripts/regression.ts --config <file.json> --suite <file.md> [--dry-run | --preflight] [--only IDs] [--data dir]');
  process.exit(2);
}

const read = (file: string) => readFileSync(file, 'utf8').replace(/^﻿/, '');
const config = RegressionConfigSchema.parse(JSON.parse(read(values.config)));
const suite = parseSuite(read(values.suite));
if (values.only) {
  const wanted = values.only.split(',').map((s) => s.trim());
  const unknown = wanted.filter((id) => !suite.cases.some((c) => c.id === id));
  if (unknown.length) throw new Error(`Not in the suite: ${unknown.join(', ')}`);
  suite.cases = suite.cases.filter((c) => wanted.includes(c.id));
}

const dataDir = values.data || process.env.DATA_DIR || path.join(root, 'data');
const ledger = ledgerFromEnv(dataDir);
const status = liveStatus({ ...process.env, ANTHROPIC_MODEL: config.model || process.env.ANTHROPIC_MODEL }, ledger);
const targets = authorizedTargetsFromEnv();
// Fails here, before any browser or spend, when the origin is not authorized.
new TargetPolicy({ targetUrl: config.targetUrl, scope: { pathPrefixes: [], allowFormSubmission: true, checkResponsive: false } }, targets, config.resourceOrigins);

console.log(`Suite: ${suite.title} - ${suite.cases.length} case(s): ${suite.cases[0]!.id} to ${suite.cases.at(-1)!.id}`);
console.log(`Target: ${config.targetUrl}   read-only: ${config.readOnly ? 'on' : 'OFF'}`);
console.log(`Model: ${status.model}   this run: up to $${config.budgetUsd.toFixed(2)} ($${config.maxCostPerCaseUsd.toFixed(2)} per case)`);
console.log(`Ledger: $${ledger.committedUsd().toFixed(2)} spent to date, $${status.remainingAggregateUsd.toFixed(2)} left under the lifetime limit`);

const live = !values.preflight && !values['dry-run'];
const problems = [...status.reasons, ...(config.budgetUsd > 0 ? [] : ['Set budgetUsd above 0 in the config.'])];
if (values['dry-run']) {
  console.log(problems.length ? `A live run would be refused:\n- ${problems.join('\n- ')}` : 'Ready for a live run. Nothing was launched or spent.');
  if (status.remainingAggregateUsd < config.budgetUsd) console.log('Note: the lifetime limit would stop this run before its own budget does.');
  process.exit(0);
}
if (live && problems.length) {
  console.error(`Live run refused:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}

const id = randomUUID();
const store = new RegressionStore(dataDir, id);
const provider = live
  ? new AnthropicCaseProvider(
      new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY, model: status.model, ledger, runId: id, runBudgetUsd: config.budgetUsd, maxOutputTokens: 2000 }),
    )
  : undefined;

const abort = new AbortController();
const terminal = createInterface({ input: process.stdin, output: process.stdout });
terminal.on('SIGINT', () => abort.abort());
process.on('SIGINT', () => abort.abort());

const report = await runRegression({
  executionId: id,
  suite,
  config,
  provider,
  authorizedTargets: targets,
  store,
  signal: abort.signal,
  ask: (message) => terminal.question(`\n${message}\n> `, { signal: abort.signal }).catch(() => 'abort'),
  log: (message) => console.log(message),
  onProgress: (r) => writeReports(store, r),
});
terminal.close();
writeReports(store, report);
console.log(`\n${report.status}: ${report.stopReason}`);
console.log(`Results: ${store.dir}`);
process.exit(report.status === 'completed' || report.status === 'preflight' ? 0 : 1);
