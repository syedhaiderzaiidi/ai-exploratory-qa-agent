/**
 * Re-runs the recorded actions of a saved run, with no AI and no cost, and saves
 * the result as a new run in the current report format. The original is not changed.
 *
 *   node scripts/reverify.ts <runId> [--user problem_user] [--out data]
 *
 * Only for SauceDemo runs: it signs in with a published test account.
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { SAUCEDEMO_ORIGIN } from '../src/agent/policy.ts';
import { RecordedProvider } from '../src/agent/providers/recorded.ts';
import { executeRun } from '../src/agent/runner.ts';
import { RunStore } from '../src/agent/store.ts';
import { RunConfigSchema } from '../src/shared/schemas.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { user: { type: 'string' }, out: { type: 'string', default: 'data' } } });
const runs = new RunStore(values.out!);
const source = await runs.load(positionals[0] ?? '');
if (!source) throw new Error('Pass the id of a saved run.');
if (new URL(source.config.targetUrl).origin !== SAUCEDEMO_ORIGIN) throw new Error('Only SauceDemo runs can be re-verified from the command line.');
const username = values.user ?? source.account?.alias ?? /\((\w+_user)\)/.exec(source.label ?? '')?.[1];
if (!username) throw new Error('The saved run does not name its account; pass --user.');

const id = randomUUID();
const { credentialsProvided: _provided, model: _model, ...saved } = source.config;
const config = RunConfigSchema.parse({
  ...saved,
  provider: 'deterministic',
  budgetUsd: 0,
  maxSteps: Math.min(150, source.steps.length + 1),
  credentials: { username, password: 'secret_sauce' },
  label: `SauceDemo (${username}), re-verified without AI from ${source.id.slice(0, 8)}`,
});
const report = await executeRun(id, config, {
  provider: new RecordedProvider(source),
  authorizedTargets: [SAUCEDEMO_ORIGIN],
  sandboxOrigins: [],
  artifactsDir: runs.artifactsDir(id),
});
await runs.save(report);
const failed = report.steps.filter((s) => s.outcome !== 'ok').length;
console.log(`${report.status}: ${report.steps.length} recorded actions replayed, ${failed} did not run.`);
for (const f of report.findings) console.log(`${f.classification} | ${f.account?.alias} | ${f.title} | steps ${f.reproductionSteps.length} | verified ${f.stepsVerified ?? '-'} | evidence ${f.evidence?.length ?? 0}`);
console.log(`Saved ${runs.runDir(id)}`);
