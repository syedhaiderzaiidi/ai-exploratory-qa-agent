/**
 * Comparative evaluation of the five execution modes under equal conditions.
 *
 *   node scripts/compare-modes.ts [--steps 80] [--repeats 1] [--configs clean,combined]
 *                                 [--provider deterministic] [--budget 0] [--out test-results/modes]
 *
 * Modes, each run against the same demo-store configuration, step limit,
 * budget, browser and time limit:
 *   1. direct          AI with minimal orchestration (strategy "direct": no heuristics,
 *                      invariants, audits or viewport plan)
 *   2. structured      AI with QA heuristics, invariants, audits and the coverage model
 *   3. deterministic   Playwright verification only (hybrid mode "verify")
 *   4. hybrid          structured exploration + independent verification + reconciliation
 *   5. hybrid+reinvestigation  as 4, plus gated targeted reinvestigation
 *
 * The default provider is the rule-based harness, so this script makes no paid
 * calls: it checks that the comparison runs and that conditions are equal. With
 * the harness, modes 1 and 2 share one decision policy and differ only in what
 * the orchestration adds, so the numbers measure orchestration, not a model.
 * A live comparison needs --provider anthropic, a positive --budget split evenly
 * across modes, and the server-side live gates; it is refused otherwise.
 *
 * Scoring uses the demo store's seeded-defect list, which no provider receives.
 * Runner modes are scored with the project's evaluator (requirement + check type);
 * every mode is also scored at requirement level so hybrid defects compare too.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ledgerFromEnv } from '../src/agent/budget.ts';
import { executeHybrid } from '../src/agent/hybrid/orchestrator.ts';
import { HybridStore } from '../src/agent/hybrid/store.ts';
import { AnthropicProvider, liveStatus } from '../src/agent/providers/anthropic.ts';
import { DeterministicProvider } from '../src/agent/providers/deterministic.ts';
import type { AgentProvider } from '../src/agent/providers/types.ts';
import { executeRun } from '../src/agent/runner.ts';
import { RunStore } from '../src/agent/store.ts';
import { DEFECT_IDS, parseDefects } from '../src/demo-store/defects.ts';
import { createDemoStore, DEMO_DEFAULT_PASSWORD, DEMO_DEFAULT_USERNAME } from '../src/demo-store/server.ts';
import { GROUND_TRUTH } from '../src/evaluator/ground-truth.ts';
import { scoreRun } from '../src/evaluator/score.ts';
import { RunConfigSchema, type RunConfig } from '../src/shared/schemas.ts';

const { values } = parseArgs({
  options: {
    steps: { type: 'string', default: '80' },
    repeats: { type: 'string', default: '1' },
    configs: { type: 'string', default: 'clean,combined' },
    provider: { type: 'string', default: 'deterministic' },
    budget: { type: 'string', default: '0' },
    out: { type: 'string', default: 'test-results/modes' },
    data: { type: 'string', default: 'test-results/modes-data' },
  },
});

const MODES = ['direct', 'structured', 'deterministic', 'hybrid', 'hybrid+reinvestigation'] as const;
type ModeName = (typeof MODES)[number];

const live = values.provider === 'anthropic';
const steps = Number(values.steps);
const repeats = Math.max(1, Number(values.repeats));
const configs = values.configs!.split(',').map((name) => ({ name, defects: name === 'clean' ? [] : name === 'combined' ? [...DEFECT_IDS] : name.split('+') }));
const runs = new RunStore(values.data!);
const store = new HybridStore(values.data!);
const ledger = ledgerFromEnv(values.data!);
const perModeBudget = live ? Number(values.budget) / (MODES.length * configs.length * repeats) : 0;
if (live) {
  const status = liveStatus(process.env, ledger);
  if (!status.available || !(perModeBudget > 0)) throw new Error(`Live comparison refused: ${status.reasons.join(' ') || 'set --budget above 0.'}`);
}

const doc = readFileSync(new URL('../docs/demo-store-requirements.md', import.meta.url), 'utf8');
const requirements = /```text\n([\s\S]*?)```/.exec(doc)?.[1] ?? doc;

function provider(runId: string, c: RunConfig): AgentProvider {
  return live ? new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.ANTHROPIC_MODEL, ledger, runId, runBudgetUsd: c.budgetUsd, strategy: c.strategy }) : new DeterministicProvider();
}

interface Row {
  config: string;
  mode: ModeName;
  repeat: number;
  id: string;
  /** Seeded defects whose requirement has a confirmed defect (requirement-level). */
  detectedRequirementLevel: string[];
  missedRequirementLevel: string[];
  /** Evaluator score (runner modes only): requirement + check type. */
  evaluatorTp?: string[];
  evaluatorFp?: number;
  confirmed: number;
  suspected: number;
  accessibility: number;
  usability: number;
  inconclusive: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
}

const rows: Row[] = [];
const truthFor = (active: string[]) => GROUND_TRUTH.filter((d) => active.includes(d.id));

for (const cfg of configs) {
  for (let rep = 1; rep <= repeats; rep++) {
    for (const mode of MODES) {
      const demo = createDemoStore({ port: 0, defects: parseDefects(cfg.defects.join(',')) });
      const url = await demo.listen();
      const origin = new URL(url).origin;
      const id = randomUUID();
      const started = Date.now();
      try {
        const config = RunConfigSchema.parse({
          targetUrl: `${url}/`,
          requirements,
          credentials: { username: DEMO_DEFAULT_USERNAME, password: DEMO_DEFAULT_PASSWORD },
          maxSteps: steps,
          budgetUsd: perModeBudget,
          provider: live ? 'anthropic' : 'deterministic',
          strategy: mode === 'direct' ? 'direct' : 'structured',
          label: `modes ${cfg.name} ${mode} #${rep}`,
        });
        const truth = truthFor(cfg.defects);
        let row: Row;
        if (mode === 'direct' || mode === 'structured') {
          const report = await executeRun(id, config, { provider: provider(id, config), authorizedTargets: [origin], sandboxOrigins: [origin], artifactsDir: runs.artifactsDir(id), headless: true });
          await runs.save(report);
          const confirmedReqs = new Set(report.findings.filter((f) => f.classification === 'confirmed-defect').map((f) => f.requirementId));
          const score = scoreRun(report, cfg.defects);
          const count = (c: string) => report.findings.filter((f) => f.classification === c).length;
          row = {
            config: cfg.name,
            mode,
            repeat: rep,
            id,
            detectedRequirementLevel: truth.filter((d) => d.requirementIds.some((r) => confirmedReqs.has(r))).map((d) => d.id),
            missedRequirementLevel: truth.filter((d) => !d.requirementIds.some((r) => confirmedReqs.has(r))).map((d) => d.id),
            evaluatorTp: score.truePositives,
            evaluatorFp: score.falsePositives.length,
            confirmed: count('confirmed-defect'),
            suspected: count('suspected-defect'),
            accessibility: count('accessibility-violation'),
            usability: count('usability-concern'),
            inconclusive: count('inconclusive'),
            modelCalls: report.usage.calls,
            inputTokens: report.usage.inputTokens,
            outputTokens: report.usage.outputTokens,
            costUsd: report.usage.actualCostUsd,
            durationMs: Date.now() - started,
          };
        } else {
          const hybridMode = mode === 'deterministic' ? 'verify' : 'hybrid';
          const report = await executeHybrid(
            id,
            { mode: hybridMode, config, label: config.label },
            {
              runs,
              store,
              authorizedTargets: [origin],
              sandboxOrigins: [origin],
              headless: true,
              explorer: hybridMode === 'hybrid' ? provider : undefined,
              investigator: mode === 'hybrid+reinvestigation' ? (runId, budget, c) => provider(runId, { ...c, budgetUsd: budget }) : undefined,
            },
          );
          const confirmed = report.defects.filter((d) => d.status === 'confirmed' || d.status === 'confirmed-by-reinvestigation');
          const confirmedReqs = new Set(confirmed.map((d) => d.requirementId));
          const phases = report.phases;
          row = {
            config: cfg.name,
            mode,
            repeat: rep,
            id,
            detectedRequirementLevel: truth.filter((d) => d.requirementIds.some((r) => confirmedReqs.has(r))).map((d) => d.id),
            missedRequirementLevel: truth.filter((d) => !d.requirementIds.some((r) => confirmedReqs.has(r))).map((d) => d.id),
            confirmed: confirmed.length,
            suspected: report.metrics.suspectedDefects,
            accessibility: report.metrics.accessibilityFindings ?? 0,
            usability: report.metrics.usabilityFindings ?? 0,
            inconclusive: 0,
            modelCalls: phases.reduce((s, p) => s + p.calls, 0),
            inputTokens: phases.reduce((s, p) => s + p.inputTokens, 0),
            outputTokens: phases.reduce((s, p) => s + p.outputTokens, 0),
            costUsd: report.metrics.costUsd,
            durationMs: Date.now() - started,
          };
        }
        rows.push(row);
        console.log(`${cfg.name.padEnd(10)} ${mode.padEnd(24)} #${rep} detected=${row.detectedRequirementLevel.length}/${truth.length} confirmed=${row.confirmed} suspected=${row.suspected} cost=$${row.costUsd.toFixed(4)} ${(row.durationMs / 1000).toFixed(1)}s`);
      } finally {
        await demo.close();
      }
    }
  }
}

mkdirSync(values.out!, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const summary = {
  generatedAt: new Date().toISOString(),
  provider: live ? 'anthropic' : 'deterministic harness (no model, $0)',
  equalConditions: { maxSteps: steps, budgetUsdPerMode: perModeBudget, repeats, browser: 'chromium (headless)' },
  note: live ? 'Live comparison.' : 'Harness comparison: modes 1 and 2 share one rule-based decision policy, so differences come from orchestration alone.',
  rows,
};
writeFileSync(path.join(values.out!, `modes-${stamp}.json`), JSON.stringify(summary, null, 2));
const md = [
  `# Mode comparison (${summary.provider})`,
  '',
  `Equal conditions: ${steps} steps, $${perModeBudget.toFixed(2)} per mode, ${repeats} repeat(s). ${summary.note}`,
  '',
  '| Config | Mode | Seeded detected (req.) | Evaluator TP / FP | Confirmed | Suspected | A11y | Usability | Inconclusive | Calls | Tokens in/out | Cost | Time |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.config} | ${r.mode} | ${r.detectedRequirementLevel.length}/${r.detectedRequirementLevel.length + r.missedRequirementLevel.length} | ${r.evaluatorTp ? `${r.evaluatorTp.length} / ${r.evaluatorFp}` : 'n/a'} | ${r.confirmed} | ${r.suspected} | ${r.accessibility} | ${r.usability} | ${r.inconclusive} | ${r.modelCalls} | ${r.inputTokens}/${r.outputTokens} | $${r.costUsd.toFixed(4)} | ${(r.durationMs / 1000).toFixed(1)} s |`,
  ),
].join('\n');
writeFileSync(path.join(values.out!, `modes-${stamp}.md`), md);
console.log(`\n${md}`);
