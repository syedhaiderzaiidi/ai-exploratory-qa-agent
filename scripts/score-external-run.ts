/**
 * Records a person's (or reviewer's) judgments of one stored hybrid execution against an external
 * answer key, as an Evaluation the dashboard can show.
 *
 *   node scripts/score-external-run.ts --judgments <file.json> [--data data] [--title "..."] [--ground-truth "..."]
 *
 * The judgments file lives outside this repository with the answer key. This script reads it, starts no
 * browser, calls no model and spends nothing. Only counts and verdicts are written; the key's text is not.
 *
 * Judgments file: { executionId, truth: [{ n, severity: "critical"|"major"|"minor"|null, detection: "full"|"partial"|"missed" }],
 *   cards: { "<defect id>": { verdict: "TP"|"DUP"|"FP"|"ADD", seeded: number[], severity?: string } },
 *   embeddedFalseClaims?: [{ card, claim, severity }] }
 * Defects with no documented severity (null) are excluded from severity-weighted figures.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { benchmarkMetrics, evaluateGates, toRiskSeverity, type Evaluation, type JudgedFinding, type TruthDefect } from '../src/quality/index.ts';
import type { HybridReport } from '../src/shared/hybrid.ts';

const { values } = parseArgs({
  options: {
    judgments: { type: 'string' },
    data: { type: 'string', default: 'data' },
    title: { type: 'string' },
    'ground-truth': { type: 'string', default: 'External answer key, kept outside the repository. Only defects with a documented severity are severity-weighted.' },
  },
});
if (!values.judgments) throw new Error('--judgments is required.');

interface Judgments {
  executionId: string;
  executionLabel?: string;
  judgedBy?: string;
  truth: Array<{ n: number; severity: string | null; detection: 'full' | 'partial' | 'missed' }>;
  cards: Record<string, { verdict: 'TP' | 'DUP' | 'FP' | 'ADD'; seeded: number[]; severity?: string }>;
  embeddedFalseClaims?: Array<{ card: string; claim: string; severity?: string }>;
}
const j = JSON.parse(readFileSync(values.judgments, 'utf8')) as Judgments;
const report = JSON.parse(readFileSync(path.join(values.data!, 'hybrid', j.executionId, 'report.json'), 'utf8')) as HybridReport;

const SEV: Record<string, string> = { critical: 'critical', major: 'high', minor: 'medium' };
const truth: TruthDefect[] = j.truth
  .filter((t) => t.severity)
  .map((t) => ({ id: `#${t.n}`, severity: toRiskSeverity(SEV[t.severity!])!, detection: t.detection }));

const findings: JudgedFinding[] = [];
const claimed = new Set<number>();
const VERDICT = { TP: 'true-positive', DUP: 'duplicate', FP: 'false-positive', ADD: 'valid-additional' } as const;
for (const d of report.defects) {
  const c = j.cards[d.id];
  if (!c) throw new Error(`No judgment for ${d.id}: every card must be judged.`);
  let verdict: JudgedFinding['verdict'] = VERDICT[c.verdict];
  if (c.verdict === 'TP' && c.seeded.length && c.seeded.every((n) => claimed.has(n))) verdict = 'duplicate';
  if (c.verdict === 'TP') c.seeded.forEach((n) => claimed.add(n));
  findings.push({ id: d.id, severity: toRiskSeverity(c.severity ?? d.severity), verdict, truthId: c.seeded[0] ? `#${c.seeded[0]}` : undefined });
}
for (const e of j.embeddedFalseClaims ?? []) findings.push({ id: `${e.card}:embedded`, severity: toRiskSeverity(e.severity), verdict: 'false-positive' });

const metrics = benchmarkMetrics({ truth, findings, costUsd: report.metrics.costUsd });
const verdict = evaluateGates({ benchmark: metrics, runComplete: report.status === 'completed', accepted: [] });
const all = j.truth.map((t) => t.detection);
const counts = { full: all.filter((x) => x === 'full').length, partial: all.filter((x) => x === 'partial').length, missed: all.filter((x) => x === 'missed').length };

const ev: Evaluation = {
  schemaVersion: 1,
  id: `scored-${j.executionLabel ?? j.executionId.slice(0, 8)}`,
  title: values.title ?? `Scored against an external key: ${j.executionLabel ?? j.executionId.slice(0, 8)}`,
  origin: 'benchmark-run',
  createdAt: new Date().toISOString(),
  executionIds: [j.executionId],
  groundTruth: values['ground-truth']!,
  provider: report.metrics.costUsd > 0 ? { id: 'anthropic', live: true } : { id: 'deterministic', live: false },
  costUsd: report.metrics.costUsd,
  durationMs: report.metrics.durationMs,
  original: { ...counts, defectsInKey: j.truth.length, documentedSeverity: truth.length, weightedScoreOutOf40: counts.full + counts.partial / 2, cards: report.defects.length, judgedBy: j.judgedBy ?? 'not recorded' },
  metrics,
  verdict,
  notes: [
    'A live execution, judged card by card against the external key after the run. The judgments are one evaluator’s opinion, not an independent second scoring.',
    'The key was known before this run, so this is not a blind result.',
    `Defects with no documented severity (${j.truth.length - truth.length} of ${j.truth.length}) are in the full/partial/missed totals but not in the severity-weighted figures.`,
  ],
};
mkdirSync(path.join(values.data!, 'evaluations'), { recursive: true });
writeFileSync(path.join(values.data!, 'evaluations', `${ev.id}.json`), JSON.stringify(ev, null, 2) + '\n');
console.log(JSON.stringify({ id: ev.id, ...counts, score: counts.full + counts.partial / 2, falsePositives: metrics.falsePositives, weightedPrecision: metrics.precision.weighted.value, riskWeightedDetection: metrics.detection.riskWeighted.value, verdict: verdict.result }, null, 1));
