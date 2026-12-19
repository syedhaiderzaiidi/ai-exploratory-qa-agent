import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEvaluation } from '../../src/quality/evaluation.ts';
import { tempDir } from '../support/fixtures.ts';
import { defect, hybrid, run } from '../support/quality-fixtures.ts';

/** The replay script re-scores stored results. It must work with no API key, no network and no browser. */

const root = path.resolve(import.meta.dirname, '../..');
const script = path.join(root, 'scripts', 'replay-offline.ts');

describe('offline replay', () => {
  const work = tempDir('qa-replay-');
  const r = run();
  mkdirSync(path.join(work, 'data-bench', 'runs', r.id), { recursive: true });
  writeFileSync(path.join(work, 'data-bench', 'runs', r.id, 'report.json'), JSON.stringify(r));
  mkdirSync(path.join(work, 'results'), { recursive: true });
  writeFileSync(
    path.join(work, 'results', 'deterministic-test.json'),
    JSON.stringify({ startedAt: '2026-12-13T20:00:00.000Z', provider: 'deterministic', providerLabel: 'Deterministic harness', status: 'completed', overall: { runs: 1, truePositives: 1, falseNegatives: 0, falsePositives: 0, precision: 1, recall: 1, totalCostUsd: 0, costIsMock: true }, runs: [{ config: 'only:cart-total-drops-line', repeat: 1, runId: r.id }, { config: 'clean', repeat: 1, runId: '99999999-9999-4999-8999-999999999999' }] }),
  );
  writeFileSync(path.join(work, 'results', 'anthropic-blocked.json'), JSON.stringify({ status: 'blocked', provider: 'anthropic', startedAt: '2026-12-13T20:00:00.000Z', runs: [] }));

  const h = hybrid([], {}, { label: 'v2.1-ponto-exec1' });
  mkdirSync(path.join(work, 'ponto', 'hybrid', h.id), { recursive: true });
  writeFileSync(path.join(work, 'ponto', 'hybrid', h.id, 'report.json'), JSON.stringify(h));
  const key = path.join(work, 'key.md');
  writeFileSync(
    key,
    ['| # | Defect | Severity | Orig E1 | E2 | E3 | Corr E1 | E2 | E3 | x | y | z | w |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|', '| #1 | one | Critical | F | F | M | F | F | F | Full | | | |', '| #2 | two | Major | P | M | M | F | F | F | Full | | | |', '| #3 | three | Not documented | M | M | M | F | F | F | Full | | | |'].join('\n'),
  );

  const out = path.join(work, 'out');
  const env = { ...process.env, ANTHROPIC_API_KEY: '', LIVE_MODE_ENABLED: '0', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9' };
  const stdout = execFileSync(process.execPath, [script, '--bench-results', path.join(work, 'results'), '--bench-data', path.join(work, 'data-bench'), '--ponto-key', key, '--ponto-data', path.join(work, 'ponto'), '--out', out, '--md', path.join(work, 'replay.md')], { env, encoding: 'utf8' });
  const files = readdirSync(out);
  const evals = files.map((f) => parseEvaluation(JSON.parse(readFileSync(path.join(out, f), 'utf8'))));

  it('runs with no key, no network and no browser, and writes only offline-replay evaluations', () => {
    expect(stdout).toMatch(/Wrote 2 evaluation/);
    expect(evals.every((e) => e !== null)).toBe(true);
    expect(evals.every((e) => e!.origin === 'offline-replay')).toBe(true);
  });

  it('says how many stored runs it could replay and skips blocked benchmarks', () => {
    const bench = evals.find((e) => e!.id.startsWith('replay-deterministic'))!;
    expect(bench.executionIds).toEqual([r.id]);
    expect(bench.notes.join(' ')).toMatch(/Only 1 of 2 run reports are stored/);
    expect(files.some((f) => f.includes('blocked'))).toBe(false);
  });

  it('scores the external key with documented severities only and leaves precision unavailable', () => {
    const ponto = evals.find((e) => e!.id === 'replay-ponto-exec1')!;
    expect(ponto.executionIds).toEqual([h.id]);
    expect(ponto.metrics.detection.bySeverity.critical).toMatchObject({ total: 1, full: 1 });
    expect(ponto.metrics.detection.bySeverity.high).toMatchObject({ total: 1, partial: 1 });
    expect(ponto.metrics.precision.overall.value).toBeNull();
    expect(ponto.original).toMatchObject({ defectsInKey: 3, documentedSeverity: 2, full: 1, partial: 1, missed: 1 });
    expect(JSON.stringify(ponto)).not.toMatch(/\bone\b|\btwo\b|three/); // no defect text is copied from the key
  });

  it('never imports a model provider, the server or a browser', () => {
    const src = readFileSync(script, 'utf8');
    expect(src).not.toMatch(/from '[^']*(providers|runner|server|playwright)[^']*'|fetch\(/);
  });
});

describe('scoring a stored execution against an external key', () => {
  const work = tempDir('qa-score-');
  const h = hybrid([defect(), defect({ id: 'D-second01', title: 'Second', signature: 'two' }), defect({ id: 'D-third001', title: 'Third', signature: 'three' })], {}, { label: 'scored' });
  mkdirSync(path.join(work, 'data', 'hybrid', h.id), { recursive: true });
  writeFileSync(path.join(work, 'data', 'hybrid', h.id, 'report.json'), JSON.stringify(h));
  const ids = h.defects.map((d) => d.id);
  const file = path.join(work, 'judgments.json');
  writeFileSync(
    file,
    JSON.stringify({
      executionId: h.id,
      executionLabel: 'scored',
      truth: [
        { n: 1, severity: 'critical', detection: 'full' },
        { n: 2, severity: 'major', detection: 'missed' },
        { n: 3, severity: null, detection: 'full' },
      ],
      cards: { [ids[0]!]: { verdict: 'TP', seeded: [1] }, [ids[1]!]: { verdict: 'DUP', seeded: [1] }, [ids[2]!]: { verdict: 'FP', seeded: [] } },
      embeddedFalseClaims: [{ card: ids[0], claim: 'x', severity: 'minor' }],
    }),
  );
  execFileSync(process.execPath, [path.join(root, 'scripts', 'score-external-run.ts'), '--judgments', file, '--data', path.join(work, 'data')], { encoding: 'utf8' });
  const ev = parseEvaluation(JSON.parse(readFileSync(path.join(work, 'data', 'evaluations', 'scored-scored.json'), 'utf8')))!;

  it('records a benchmark evaluation that weights only the defects with a documented severity', () => {
    expect(ev.origin).toBe('benchmark-run');
    expect(ev.metrics.detection.bySeverity.critical).toMatchObject({ total: 1, full: 1 });
    expect(ev.metrics.detection.bySeverity.high).toMatchObject({ total: 1, missed: 1 });
    expect(ev.original).toMatchObject({ full: 2, missed: 1, documentedSeverity: 2, defectsInKey: 3 });
  });

  it('counts a repeat as a duplicate and a judged-false claim, including one embedded in a card, as false positives', () => {
    expect(ev.metrics.findings.duplicates).toBe(1);
    expect(ev.metrics.falsePositives).toBe(2);
    expect(ev.notes.join(' ')).toMatch(/not a blind result/);
  });
});
