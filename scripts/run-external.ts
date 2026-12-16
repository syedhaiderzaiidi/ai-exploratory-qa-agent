/**
 * CLI: run the agent once against the public SauceDemo practice site.
 *
 *   node scripts/run-external.ts [--provider deterministic|anthropic] [--steps 120]
 *                                [--budget 2] [--user standard_user] [--out data]
 *
 * Only the accounts SauceDemo publishes on its login page are used. A live run
 * spends from the shared usage ledger and needs an explicit --budget.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { ledgerFromEnv } from '../src/agent/budget.ts';
import { SAUCEDEMO_ORIGIN } from '../src/agent/policy.ts';
import { AnthropicProvider, liveStatus } from '../src/agent/providers/anthropic.ts';
import { DeterministicProvider } from '../src/agent/providers/deterministic.ts';
import { executeRun } from '../src/agent/runner.ts';
import { RunStore } from '../src/agent/store.ts';
import { RunConfigSchema } from '../src/shared/schemas.ts';
import { loadDotEnv } from '../src/server/main.ts';

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'deterministic' },
    steps: { type: 'string', default: '120' },
    budget: { type: 'string', default: '0' },
    user: { type: 'string', default: 'standard_user' },
    out: { type: 'string', default: 'data' },
  },
});
loadDotEnv();

const doc = readFileSync(new URL('../docs/saucedemo-requirements.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const requirements = /```text\n([\s\S]*?)```/.exec(doc)![1]!.trim();
const runs = new RunStore(values.out!);
const id = randomUUID();
const config = RunConfigSchema.parse({
  targetUrl: `${SAUCEDEMO_ORIGIN}/`,
  requirements,
  credentials: { username: values.user, password: 'secret_sauce' },
  maxSteps: Number(values.steps),
  budgetUsd: Number(values.budget),
  provider: values.provider,
  label: `SauceDemo (${values.user})`,
});

let provider;
if (config.provider === 'anthropic') {
  // The ledger is the one the dashboard and benchmark use, so the cap covers all three.
  const ledger = ledgerFromEnv(process.env.DATA_DIR || path.resolve(import.meta.dirname, '../data'));
  const status = liveStatus(process.env, ledger);
  if (!status.available || !(config.budgetUsd > 0)) {
    console.error(`Live run refused: ${status.reasons.join(' ') || 'pass --budget with a positive amount.'}`);
    process.exit(1);
  }
  provider = new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY, model: status.model, ledger, runId: id, runBudgetUsd: config.budgetUsd, strategy: config.strategy });
} else {
  provider = new DeterministicProvider();
}

const report = await executeRun(id, config, {
  provider,
  authorizedTargets: [SAUCEDEMO_ORIGIN],
  sandboxOrigins: [],
  artifactsDir: runs.artifactsDir(id),
  onEvent: (e) => console.log(`[${e.type}] ${e.message}`),
});
await runs.save(report);
const s = report.summary;
console.log(
  JSON.stringify(
    {
      status: report.status,
      stopReason: s.stopReason,
      adapter: report.environment.adapter,
      requirements: `${s.requirementsCovered}/${s.requirementsTotal}`,
      scenariosAttempted: s.scenariosAttempted,
      confirmed: s.confirmedDefects,
      suspected: s.suspectedDefects,
      observations: s.observations,
      actions: report.steps.length,
      refusedOrFailedActions: report.steps.filter((x) => x.outcome !== 'ok').length,
      seconds: Math.round((report.durationMs ?? 0) / 1000),
      tokens: { input: report.usage.inputTokens, output: report.usage.outputTokens },
      costUsd: report.usage.actualCostUsd,
    },
    null,
    2,
  ),
);
console.log(report.findings.map((f) => `${f.classification} ${f.verificationStatus} ${f.requirementId ?? '-'} ${f.title}`).join('\n') || 'no findings');
console.log(`Saved ${runs.runDir(id)}`);
