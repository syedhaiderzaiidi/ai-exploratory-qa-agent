/**
 * Benchmark: run the agent against the demo store in several configurations and
 * score each run with the separate evaluator (hidden ground truth).
 *
 *   node bench/run-benchmark.ts [--repeats 3] [--steps 120] [--quick]
 *                               [--provider deterministic|anthropic] [--budget 0]
 *
 * Configurations: clean (no defects), each seeded defect alone, all combined.
 * The agent never receives defect names, ground truth or expected locations: the
 * defect switches go to the store process only.
 *
 * Output:
 *   benchmarks/results/<provider>-<stamp>.json  summary (scores + run IDs, no secrets)
 *   benchmarks/results/<provider>-<stamp>.md    human-readable table
 *   data-bench/runs/<id>/                       raw run reports + screenshots (git-ignored)
 *
 * Live mode (--provider anthropic) is refused unless the server-side live gates
 * pass (LIVE_MODE_ENABLED=1, ANTHROPIC_API_KEY, LIVE_VERIFIED_FUNDS_USD>0, known
 * price, remaining aggregate allowance) AND --budget is positive. A refused live
 * benchmark records a "blocked" result; it never falls back to the harness.
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDemoStore, DEMO_DEFAULT_PASSWORD, DEMO_DEFAULT_USERNAME } from '../src/demo-store/server.ts';
import { DEFECT_IDS, parseDefects } from '../src/demo-store/defects.ts';
import { executeRun } from '../src/agent/runner.ts';
import { DeterministicProvider } from '../src/agent/providers/deterministic.ts';
import { AnthropicProvider, liveStatus } from '../src/agent/providers/anthropic.ts';
import type { AgentProvider } from '../src/agent/providers/types.ts';
import { ledgerFromEnv } from '../src/agent/budget.ts';
import { RunStore } from '../src/agent/store.ts';
import { appVersion, playwrightVersion } from '../src/agent/versions.ts';
import { RunConfigSchema } from '../src/shared/schemas.ts';
import { fmtMetric, scoreRun, type RunScore } from '../src/evaluator/score.ts';
import { evaluationFor, riskMetricsForRuns } from '../src/evaluator/risk.ts';
import { percent } from '../src/quality/ratio.ts';
import type { RunReport } from '../src/shared/schemas.ts';

const { values } = parseArgs({
  options: {
    repeats: { type: 'string', default: '3' },
    steps: { type: 'string', default: '120' },
    quick: { type: 'boolean', default: false },
    provider: { type: 'string', default: 'deterministic' },
    budget: { type: 'string', default: '0' },
    out: { type: 'string', default: 'benchmarks/results' },
    data: { type: 'string', default: 'data-bench' },
  },
});

try {
  process.loadEnvFile('.env');
} catch {
  /* optional */
}

const provider = values.provider === 'anthropic' ? 'anthropic' : 'deterministic';
const repeats = Math.max(1, Number(values.repeats));
const maxSteps = Number(values.steps);
const totalBudget = Number(values.budget);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync(values.out!, { recursive: true });

interface BenchConfig {
  name: string;
  defects: string[];
}
const configs: BenchConfig[] = values.quick
  ? [
      { name: 'clean', defects: [] },
      { name: 'combined', defects: [...DEFECT_IDS] },
    ]
  : [
      { name: 'clean', defects: [] },
      ...DEFECT_IDS.map((d) => ({ name: `only:${d}`, defects: [d] })),
      { name: 'combined', defects: [...DEFECT_IDS] },
    ];

const requirementsDoc = readFileSync(new URL('../docs/demo-store-requirements.md', import.meta.url), 'utf8');
const requirements = /```text\n([\s\S]*?)```/.exec(requirementsDoc)?.[1] ?? requirementsDoc;

function gitCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

const meta = {
  startedAt: new Date().toISOString(),
  provider,
  providerLabel: provider === 'anthropic' ? 'Anthropic Claude (live)' : 'Deterministic harness (no AI)',
  repeats,
  maxSteps,
  quick: values.quick,
  versions: { app: appVersion(), node: process.version, playwright: playwrightVersion(), commit: gitCommit(), platform: process.platform },
};

const runs = new RunStore(values.data!);
// One shared ledger (the server's DATA_DIR) so the aggregate cap covers dashboard and benchmark spend together.
const ledger = ledgerFromEnv(process.env.DATA_DIR || 'data');

if (provider === 'anthropic') {
  const status = liveStatus(process.env, ledger);
  const reasons = [...status.reasons];
  if (!(totalBudget > 0)) reasons.push('A positive --budget is required for a live benchmark.');
  if (totalBudget > status.remainingAggregateUsd) reasons.push(`--budget ${totalBudget} exceeds remaining aggregate allowance ${status.remainingAggregateUsd.toFixed(2)}.`);
  if (!status.available || reasons.length) {
    const blocked = { ...meta, status: 'blocked', reasons, results: [] };
    const file = path.join(values.out!, `${provider}-${stamp}.json`);
    writeFileSync(file, JSON.stringify(blocked, null, 2) + '\n');
    console.error('Live benchmark blocked. No runs were started and no harness results were substituted:');
    for (const r of reasons) console.error(`  - ${r}`);
    console.error(`Recorded ${file}`);
    process.exit(2);
  }
}

const perRunBudget = provider === 'anthropic' ? totalBudget / (configs.length * repeats) : 0;

function makeProvider(runId: string): AgentProvider {
  if (provider === 'deterministic') return new DeterministicProvider();
  return new AnthropicProvider({
    apiKey: process.env.ANTHROPIC_API_KEY,
    model: process.env.ANTHROPIC_MODEL,
    ledger,
    runId,
    runBudgetUsd: perRunBudget,
  });
}

interface RunRecord {
  config: string;
  repeat: number;
  runId: string;
  score: RunScore;
}
const records: RunRecord[] = [];
/** Kept in memory only, for the risk-weighted figures; the stored run reports are the record. */
const scored: Array<{ report: RunReport; active: string[]; key: string; config: string }> = [];

for (const cfg of configs) {
  for (let rep = 1; rep <= repeats; rep++) {
    const store = createDemoStore({ port: 0, defects: parseDefects(cfg.defects.join(',')) });
    const url = await store.listen();
    const origin = new URL(url).origin;
    const id = randomUUID();
    try {
      const config = RunConfigSchema.parse({
        targetUrl: `${url}/`,
        requirements,
        credentials: { username: DEMO_DEFAULT_USERNAME, password: DEMO_DEFAULT_PASSWORD },
        maxSteps,
        budgetUsd: perRunBudget,
        provider,
        label: `bench ${cfg.name} #${rep}`,
      });
      const report = await executeRun(id, config, {
        provider: makeProvider(id),
        authorizedTargets: [origin],
        sandboxOrigins: [origin],
        artifactsDir: runs.artifactsDir(id),
        headless: true,
      });
      await runs.save(report);
      const score = scoreRun(report, cfg.defects);
      records.push({ config: cfg.name, repeat: rep, runId: id, score });
      scored.push({ report, active: cfg.defects, key: id, config: cfg.name });
      console.log(
        `${cfg.name.padEnd(42)} #${rep} ${score.status.padEnd(9)} TP=${score.truePositives.length} FN=${score.falseNegatives.length} FP=${score.falsePositives.length} ` +
          `P=${fmtMetric(score.precision)} R=${fmtMetric(score.recall)} cov=${score.coveragePct}% ${(score.durationMs / 1000).toFixed(1)}s`,
      );
    } finally {
      await store.close();
    }
  }
}

// ---- aggregate ----
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
function ratio(n: number, d: number): number | null {
  return d ? n / d : null;
}

const rows = configs.map((cfg) => {
  const rs = records.filter((r) => r.config === cfg.name);
  const tp = rs.reduce((a, r) => a + r.score.truePositives.length, 0);
  const fn = rs.reduce((a, r) => a + r.score.falseNegatives.length, 0);
  const fp = rs.reduce((a, r) => a + r.score.falsePositives.length, 0);
  const repro = rs.map((r) => r.score.reproductionRate).filter((x): x is number => x !== null);
  // Consistent = every repeat produced the same TP set, FP count and status.
  const sig = (r: RunRecord) => JSON.stringify([r.score.status, [...r.score.truePositives].sort(), r.score.falsePositives.length]);
  return {
    config: cfg.name,
    seededDefects: cfg.defects.length,
    runs: rs.length,
    truePositives: tp,
    falseNegatives: fn,
    falsePositives: fp,
    suspectedUnmatched: rs.reduce((a, r) => a + r.score.suspectedUnmatched, 0),
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    reproductionRate: repro.length ? repro.reduce((a, b) => a + b, 0) / repro.length : null,
    medianCoveragePct: median(rs.map((r) => r.score.coveragePct)),
    medianDurationMs: median(rs.map((r) => r.score.durationMs)),
    consistentAcrossRepeats: new Set(rs.map(sig)).size === 1,
    statuses: [...new Set(rs.map((r) => r.score.status))],
    costUsd: rs.reduce((a, r) => a + r.score.actualCostUsd, 0),
    inputTokens: rs.reduce((a, r) => a + r.score.inputTokens, 0),
    outputTokens: rs.reduce((a, r) => a + r.score.outputTokens, 0),
  };
});

const tpAll = rows.reduce((a, r) => a + r.truePositives, 0);
const fnAll = rows.reduce((a, r) => a + r.falseNegatives, 0);
const fpAll = rows.reduce((a, r) => a + r.falsePositives, 0);
const overall = {
  runs: records.length,
  truePositives: tpAll,
  falseNegatives: fnAll,
  falsePositives: fpAll,
  precision: ratio(tpAll, tpAll + fpAll),
  recall: ratio(tpAll, tpAll + fnAll),
  cleanRunFalsePositives: rows.find((r) => r.config === 'clean')?.falsePositives ?? 0,
  configsConsistent: rows.filter((r) => r.consistentAcrossRepeats).length,
  configs: rows.length,
  totalCostUsd: rows.reduce((a, r) => a + r.costUsd, 0),
  costIsMock: provider === 'deterministic',
};

// Risk-weighted figures (V2.2). Additive: every original field above is unchanged, so earlier result files stay comparable.
const riskOverall = riskMetricsForRuns(scored);
const riskByConfig = Object.fromEntries(configs.map((c) => [c.name, riskMetricsForRuns(scored.filter((r) => r.config === c.name))]));
const evaluation = evaluationFor({
  id: `bench-${provider}-${stamp}`.toLowerCase(),
  title: `${meta.providerLabel} · demo store benchmark`,
  origin: 'benchmark-run',
  runs: scored,
  groundTruth: 'Seeded defects of the demo store, held by the evaluator and never given to the agent.',
  original: { precision: overall.precision, recall: overall.recall, truePositives: tpAll, falseNegatives: fnAll, falsePositives: fpAll },
});
mkdirSync(path.join(values.data!, 'evaluations'), { recursive: true });
writeFileSync(path.join(values.data!, 'evaluations', `${evaluation.id}.json`), JSON.stringify(evaluation, null, 2) + '\n');

const summary = { ...meta, finishedAt: new Date().toISOString(), status: 'completed', overall, rows, runs: records, risk: { overall: riskOverall, byConfig: riskByConfig, trust: evaluation.verdict } };
const base = path.join(values.out!, `${provider}-${stamp}`);
writeFileSync(`${base}.json`, JSON.stringify(summary, null, 2) + '\n');

const md: string[] = [
  `# Benchmark: ${meta.providerLabel}`,
  '',
  `Started ${meta.startedAt} · commit ${meta.versions.commit} · Node ${meta.versions.node} · Playwright ${meta.versions.playwright} · ${repeats} repeat(s) · max ${maxSteps} actions/run`,
  '',
  '| Configuration | Runs | TP | FN | FP | Precision | Recall | Reproduced | Coverage (median) | Duration (median) | Consistent |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.config} | ${r.runs} | ${r.truePositives} | ${r.falseNegatives} | ${r.falsePositives} | ${fmtMetric(r.precision)} | ${fmtMetric(r.recall)} | ${fmtMetric(r.reproductionRate)} | ${r.medianCoveragePct}% | ${(r.medianDurationMs / 1000).toFixed(1)} s | ${r.consistentAcrossRepeats ? 'yes' : 'no'} |`,
  ),
  `| **All** | ${overall.runs} | ${tpAll} | ${fnAll} | ${fpAll} | ${fmtMetric(overall.precision)} | ${fmtMetric(overall.recall)} | | | | ${overall.configsConsistent}/${overall.configs} |`,
  '',
  `Cost: $${overall.totalCostUsd.toFixed(4)}${overall.costIsMock ? ' (deterministic harness: no paid inference)' : ''}`,
  '',
  '## Risk-weighted evaluation (V2.2)',
  '',
  `Weights ${Object.entries(riskOverall.weights).map(([k, v]) => `${k} ${v}`).join(' · ')}. Severities of the seeded defects are the evaluation's own assignment (see src/evaluator/risk.ts).`,
  '',
  '| Severity | Seeded | Detected | Detection rate | Precision (claims) |',
  '|---|---|---|---|---|',
  ...(['critical', 'high', 'medium', 'low'] as const).map((s) => `| ${s} | ${riskOverall.detection.bySeverity[s].total} | ${riskOverall.detection.bySeverity[s].full} | ${percent(riskOverall.detection.bySeverity[s].rate)} | ${percent(riskOverall.precision.bySeverity[s].precision)} |`),
  '',
  `Risk-weighted detection ${percent(riskOverall.detection.riskWeightedStrict.value)} (strict) · weighted precision ${percent(riskOverall.precision.weighted.value)} · false positives ${riskOverall.falsePositives} · false negatives ${riskOverall.falseNegatives} · incorrect passes ${riskOverall.incorrectPass.incorrect} of ${riskOverall.incorrectPass.judged} judged · duplicates ${riskOverall.findings.duplicates} · critical requirement coverage ${percent(riskOverall.criticalCoverage)}`,
  '',
  `Trust gates (agent reliability, not release readiness): **${evaluation.verdict.result}**. ${evaluation.verdict.summary}`,
  '',
];
writeFileSync(`${base}.md`, md.join('\n'));
console.log('\n' + md.join('\n'));
console.log(`Wrote ${base}.json and ${base}.md; raw runs in ${values.data}/runs`);
