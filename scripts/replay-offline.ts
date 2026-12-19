/**
 * Offline replay: re-scores results that are already stored with the V2.2 risk-based evaluation.
 *
 *   node scripts/replay-offline.ts [--bench-results benchmarks/results] [--bench-data data-bench]
 *                                  [--ponto-key <path to the evaluation's DEFECT-BY-DEFECT.md> --ponto-data data-v21-ponto]
 *                                  [--out <dir>/evaluations] [--md benchmarks/results/v2.2-offline-replay.md]
 *
 * This script starts no browser, calls no model provider and makes no network request, so it
 * needs no API key and spends nothing. It reads stored reports and writes Evaluation records
 * labelled `offline-replay`. A replay re-scores; it never adds a discovery, and the dashboard
 * says so wherever a replayed figure appears.
 *
 * The Ponto answer key lives outside this repository. It is read from the path you supply and
 * only aggregate figures (counts by severity, rates) are written out; no defect text is copied.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { evaluationFor } from '../src/evaluator/risk.ts';
import { DEFECT_IDS } from '../src/demo-store/defects.ts';
import { benchmarkMetrics, type Evaluation, type RiskSeverity, type TruthDefect } from '../src/quality/index.ts';
import { evaluateGates, percent } from '../src/quality/index.ts';
import type { HybridReport } from '../src/shared/hybrid.ts';
import type { RunReport } from '../src/shared/schemas.ts';

const { values } = parseArgs({
  options: {
    'bench-results': { type: 'string', default: 'benchmarks/results' },
    'bench-data': { type: 'string', default: 'data-bench' },
    'ponto-key': { type: 'string' },
    'ponto-data': { type: 'string', default: 'data-v21-ponto' },
    out: { type: 'string', default: 'data-bench/evaluations' },
    md: { type: 'string' },
  },
});

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

mkdirSync(values.out!, { recursive: true });
const written: Evaluation[] = [];
const lines: string[] = [];
const save = (e: Evaluation) => {
  writeFileSync(path.join(values.out!, `${e.id}.json`), JSON.stringify(e, null, 2) + '\n');
  written.push(e);
};

/* ---------- demo-store benchmark runs (the in-repo seeded defect list) ---------- */

interface BenchSummary {
  startedAt: string;
  provider: string;
  providerLabel?: string;
  status: string;
  quick?: boolean;
  repeats?: number;
  overall?: { runs: number; truePositives: number; falseNegatives: number; falsePositives: number; precision: number | null; recall: number | null; totalCostUsd: number; costIsMock: boolean };
  runs?: Array<{ config: string; repeat: number; runId: string }>;
}

lines.push('# V2.2 offline replay', '', 'Stored results re-scored with the risk-based evaluation. No model was called, no browser was started and nothing was spent. A replay adds no discovery.', '');
lines.push('## Demo-store benchmark runs (seeded defects, answer key in the evaluator)', '');
lines.push('| Benchmark | Runs replayed | Original recall | Original precision | Risk-weighted detection | Weighted precision | Critical seeded found | Trust gates |', '|---|---|---|---|---|---|---|---|');

const resultsDir = values['bench-results']!;
if (existsSync(resultsDir)) {
  for (const file of readdirSync(resultsDir).filter((f) => f.endsWith('.json')).sort()) {
    const summary = readJson<BenchSummary>(path.join(resultsDir, file));
    if (!summary || summary.status !== 'completed' || !summary.runs?.length) continue;
    const loaded: Array<{ report: RunReport; active: string[]; key: string }> = [];
    for (const r of summary.runs) {
      const report = readJson<RunReport>(path.join(values['bench-data']!, 'runs', r.runId, 'report.json'));
      if (!report) continue;
      const active = r.config === 'clean' ? [] : r.config === 'combined' ? [...DEFECT_IDS] : r.config.startsWith('only:') ? [r.config.slice(5)] : [];
      loaded.push({ report, active, key: r.runId });
    }
    const stem = file.replace(/\.json$/, '');
    if (!loaded.length) {
      lines.push(`| ${stem} | 0 of ${summary.runs.length} stored | | | | | | Not replayable: run reports are not stored here |`);
      continue;
    }
    const complete = loaded.length === summary.runs.length;
    const ev = evaluationFor({
      id: `replay-${stem}`,
      title: `Offline replay: ${summary.providerLabel ?? summary.provider} benchmark ${summary.startedAt.slice(0, 10)}${summary.quick ? ' (quick)' : ''}`,
      origin: 'offline-replay',
      runs: loaded,
      groundTruth: 'Demo-store seeded defects with the evaluator’s answer key (severity assigned in src/evaluator/risk.ts).',
      original: summary.overall as unknown as Record<string, unknown> | undefined,
      notes: [
        'Re-scored from stored run reports; the agent was not run again.',
        complete ? 'Every run report named by the benchmark summary was found.' : `Only ${loaded.length} of ${summary.runs.length} run reports are stored; figures cover those.`,
      ],
    });
    save(ev);
    const m = ev.metrics;
    lines.push(
      `| ${stem} | ${loaded.length} of ${summary.runs.length} | ${summary.overall?.recall == null ? 'n/a' : percent(summary.overall.recall)} | ${summary.overall?.precision == null ? 'n/a' : percent(summary.overall.precision)} | ${percent(m.detection.riskWeighted.value)} | ${percent(m.precision.weighted.value)} | ${m.detection.bySeverity.critical.full} of ${m.detection.bySeverity.critical.total} | ${ev.verdict.result} |`,
    );
  }
}
lines.push('', 'Original recall and precision are the figures published when the benchmark ran and are unchanged. Risk-weighted detection weights each seeded defect by severity (Critical 10, High 5, Medium 2, Low 1; partial detections earn half).', '');

/* ---------- Ponto (answer key outside the repository) ---------- */

const SEVERITY: Record<string, RiskSeverity> = { critical: 'critical', major: 'high', minor: 'medium' };
const DETECTION = { F: 'full', P: 'partial', M: 'missed' } as const;

function parseKey(file: string) {
  const rows: Array<{ n: number; severity: RiskSeverity | null; orig: Array<keyof typeof DETECTION> }> = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim());
    const m = /^#(\d+)$/.exec(cells[1] ?? '');
    if (!m || cells.length < 10) continue;
    const orig = [cells[4], cells[5], cells[6]] as Array<keyof typeof DETECTION>;
    if (!orig.every((c) => c in DETECTION)) continue;
    rows.push({ n: Number(m[1]), severity: SEVERITY[(cells[3] ?? '').toLowerCase()] ?? null, orig });
  }
  return rows;
}

const keyPath = values['ponto-key'];
if (keyPath) {
  lines.push('## Ponto executions (answer key outside the repository; scored once, now unblinded)', '');
  const key = existsSync(keyPath) ? parseKey(keyPath) : [];
  const hybridDir = path.join(values['ponto-data']!, 'hybrid');
  const reports: HybridReport[] = existsSync(hybridDir) ? readdirSync(hybridDir).map((id) => readJson<HybridReport>(path.join(hybridDir, id, 'report.json'))).filter((r): r is HybridReport => !!r) : [];
  if (!key.length) lines.push('The answer key could not be read, so nothing was replayed.', '');
  else {
    lines.push('Detection comes from the original V2.1 report’s per-defect judgments. The 20 defects with a documented severity are weighted; the others have no documented severity, so they are excluded from severity-weighted figures and counted only in the totals below. Findings were not re-judged, so precision, false positives and incorrect passes are unavailable.', '');
    lines.push('| Execution | Full / partial / missed (all 40) | Critical found | High found | Risk-weighted detection (documented severities) | Trust gates |', '|---|---|---|---|---|---|');
    for (let n = 1; n <= 3; n++) {
      const report = reports.find((r) => r.label === `v2.1-ponto-exec${n}`);
      if (!report) {
        lines.push(`| exec${n} | not stored in ${values['ponto-data']} | | | | |`);
        continue;
      }
      const truth: TruthDefect[] = key.filter((k) => k.severity).map((k) => ({ id: `#${k.n}`, severity: k.severity!, detection: DETECTION[k.orig[n - 1]!] }));
      const all = key.map((k) => DETECTION[k.orig[n - 1]!]);
      const metrics = benchmarkMetrics({ truth, findings: [], costUsd: report.metrics.costUsd });
      const verdict = evaluateGates({ benchmark: metrics, runComplete: report.status === 'completed', accepted: [] });
      const counts = { full: all.filter((x) => x === 'full').length, partial: all.filter((x) => x === 'partial').length, missed: all.filter((x) => x === 'missed').length };
      const ev: Evaluation = {
        schemaVersion: 1,
        id: `replay-ponto-exec${n}`,
        title: `Offline replay: Ponto execution ${n}, original V2.1 report`,
        origin: 'offline-replay',
        createdAt: new Date().toISOString(),
        executionIds: [report.id],
        groundTruth: 'Ponto seeded-defect answer key (kept outside the repository): 20 defects with documented severity, 20 without. Only the documented 20 are severity-weighted.',
        provider: { id: 'anthropic', live: true },
        costUsd: report.metrics.costUsd,
        durationMs: null,
        original: { ...counts, defectsInKey: key.length, documentedSeverity: truth.length },
        metrics,
        verdict,
        notes: [
          'Re-scored from the stored report and the published per-defect judgments; the agent was not run again and nothing new was discovered.',
          'Findings were not re-judged here: precision, false positives and incorrect passes are unavailable, not zero.',
          'The key was read after these executions, so this is not a blind result.',
        ],
      };
      save(ev);
      const b = metrics.detection.bySeverity;
      lines.push(`| exec${n} | ${counts.full} / ${counts.partial} / ${counts.missed} | ${b.critical.full} of ${b.critical.total} | ${b.high.full} of ${b.high.total} | ${percent(metrics.detection.riskWeighted.value)} | ${verdict.result} |`);
    }
    lines.push('');
  }
}

lines.push('## SauceDemo and other applications without a known defect list', '', 'No ground truth exists for these, so no recall, missed-defect count or detection rate is calculated. Their executions appear in the dashboard with live exploratory metrics only (findings, verification state, coverage, cost).', '');

if (values.md) {
  mkdirSync(path.dirname(values.md), { recursive: true });
  writeFileSync(values.md, lines.join('\n') + '\n');
}
console.log(lines.join('\n'));
console.log(`\nWrote ${written.length} evaluation record(s) to ${values.out}`);
