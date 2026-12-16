/**
 * Consolidated, read-only comparison of saved hybrid executions.
 *
 *   node scripts/benchmark-summary.ts <executionId...> --out data/exports/name [--data data] [--meta meta.json]
 *
 * Writes <out>.json and a standalone <out>.html. Source reports are only read.
 * No ground truth is used, so nothing here is precision or recall.
 */
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { HybridReport, TestResult } from '../src/shared/hybrid.ts';
import type { RunReport } from '../src/shared/schemas.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, data: { type: 'string', default: 'data' }, meta: { type: 'string' } },
});
if (!positionals.length || !values.out) throw new Error('Usage: node scripts/benchmark-summary.ts <executionId...> --out <path> [--data data] [--meta meta.json]');
const data = path.resolve(values.data!);
const meta = values.meta ? (JSON.parse(await readFile(values.meta, 'utf8')) as Record<string, string>) : {};

const json = async <T>(file: string) => JSON.parse(await readFile(file, 'utf8')) as T;
const images = async (dir: string): Promise<number> => (await readdir(dir, { recursive: true }).catch(() => [])).filter((f) => String(f).endsWith('.png')).length;
const count = <T>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length;

/** Actions and checks of an exploration run, split by the viewport in force at each step. */
function byViewport(run: RunReport | undefined) {
  const out = { desktop: { actions: 0, checks: 0, requirements: new Set<string>() }, mobile: { actions: 0, checks: 0, requirements: new Set<string>() } };
  let width = 1280;
  for (const step of run?.steps ?? []) {
    const a = step.action;
    if (a.type === 'set_viewport' && step.outcome === 'ok') width = a.width;
    const side = width < 768 ? out.mobile : out.desktop;
    side.actions += 1;
    if (a.type === 'check' && step.outcome === 'ok') {
      side.checks += 1;
      side.requirements.add(a.requirementId);
    }
  }
  return {
    desktop: { actions: out.desktop.actions, checks: out.desktop.checks, requirementsChecked: out.desktop.requirements.size },
    mobile: { actions: out.mobile.actions, checks: out.mobile.checks, requirementsChecked: out.mobile.requirements.size },
  };
}

async function summarise(id: string) {
  const report = await json<HybridReport>(path.join(data, 'hybrid', id, 'report.json'));
  const loadRun = (runId: string) => json<RunReport>(path.join(data, 'runs', runId, 'report.json'));
  const aiSource = report.sources.find((s) => s.role === 'ai');
  const explore = aiSource ? await loadRun(aiSource.executionId) : undefined;
  const reinvestigations = await Promise.all(report.investigations.flatMap((i) => i.runIds).map(loadRun));
  const { results, defects, metrics, coverage } = report;
  const isConfirmed = (s: string) => s === 'confirmed' || s === 'confirmed-by-reinvestigation';
  const reproduction = (rs: TestResult[]) => {
    const failed = rs.filter((r) => r.outcome === 'fail' || r.reproduced === false);
    return { failures: failed.length, reproduced: count(failed, (r) => r.reproduced === true), notReproduced: count(failed, (r) => r.reproduced === false), notAttempted: count(failed, (r) => r.reproduced === null) };
  };
  const tested = (rs: TestResult[]) => new Set(rs.filter((r) => r.outcome === 'pass' || r.outcome === 'fail').map((r) => r.requirementId).filter((r) => r !== 'GENERIC'));
  const combined = new Set([...tested(results.ai), ...tested(results.deterministic)]);
  let screenshots = await images(path.join(data, 'hybrid', id));
  for (const run of [explore, ...reinvestigations]) if (run) screenshots += await images(path.join(data, 'runs', run.id));

  return {
    id,
    label: report.label ?? '',
    status: report.status,
    stopReason: report.stopReason,
    createdAt: report.createdAt,
    model: explore?.provider.model ?? explore?.provider.label ?? 'none',
    live: explore?.provider.live ?? false,
    explorationStop: explore?.summary.stopReason ?? 'not run',
    findings: {
      independentAi: metrics.aiFindings,
      independentPlaywright: metrics.deterministicFindings,
      overlapping: metrics.overlapping,
      aiOnly: count(defects, (d) => d.discovery === 'ai'),
      playwrightOnly: count(defects, (d) => d.discovery === 'deterministic'),
      additionalFromReinvestigation: count(defects, (d) => d.discovery === 'assisted'),
      confirmedByReinvestigation: count(defects, (d) => d.status === 'confirmed-by-reinvestigation'),
      confirmed: metrics.confirmedDefects,
      suspected: metrics.suspectedDefects,
      confirmedByDiscovery: {
        ai: count(defects, (d) => isConfirmed(d.status) && d.discovery === 'ai'),
        playwright: count(defects, (d) => isConfirmed(d.status) && d.discovery === 'deterministic'),
        both: count(defects, (d) => isConfirmed(d.status) && d.discovery === 'both'),
        assisted: count(defects, (d) => isConfirmed(d.status) && d.discovery === 'assisted'),
      },
    },
    discrepancies: { raised: metrics.discrepancies, resolved: metrics.resolved, open: metrics.remaining, investigated: count(report.investigations, (i) => i.aiAttempts > 0) },
    coverage: {
      requirementsTotal: report.requirements.length,
      requirementsByAi: tested(results.ai).size,
      requirementsByPlaywright: tested(results.deterministic).size,
      requirementsCombined: combined.size,
      notCovered: report.requirements.map((r) => r.id).filter((r) => !combined.has(r)),
      criteria: coverage.totals,
    },
    reproduction: { ai: reproduction(results.ai), playwright: reproduction(results.deterministic) },
    actions: {
      exploration: explore?.steps.length ?? 0,
      reinvestigation: reinvestigations.reduce((s, r) => s + r.steps.length, 0),
      playwrightRecordedSteps: results.deterministic.reduce((s, r) => s + r.steps.length, 0),
    },
    tokens: { input: metrics.inputTokens, output: metrics.outputTokens },
    durationMs: metrics.durationMs,
    phases: report.phases,
    costUsd: metrics.costUsd,
    costPerConfirmedDefectUsd: metrics.costPerConfirmedDefectUsd,
    screenshots,
    viewport: {
      ai: byViewport(explore),
      playwright: { desktopResults: count(results.deterministic, (r) => r.feature !== 'layout.responsive'), mobileResults: count(results.deterministic, (r) => r.feature === 'layout.responsive') },
    },
    defects: defects.map((d) => ({ id: d.id, signature: d.signature, title: d.title, requirementId: d.requirementId, status: d.status, discovery: d.discovery, severity: d.severity, actual: d.actual, items: d.items, path: d.path, steps: d.steps, evidence: d.evidence.length })),
    reportHtml: path.relative(path.resolve(path.dirname(values.out!)), path.join(data, 'hybrid', id, 'report.html')).replace(/\\/g, '/'),
  };
}

const runs = await Promise.all(positionals.map(summarise));

/** Which check-backed findings recur across executions. Model notes are free text and are not matched. */
const recurrence = new Map<string, { title: string; seenIn: number[] }>();
runs.forEach((run, i) => {
  for (const d of run.defects.filter((x) => !x.signature.startsWith('note|'))) {
    const entry = recurrence.get(d.signature) ?? { title: d.title, seenIn: [] };
    if (!entry.seenIn.includes(i + 1)) entry.seenIn.push(i + 1);
    recurrence.set(d.signature, entry);
  }
});

const summary = { generatedAt: new Date().toISOString(), meta, executions: runs, recurrence: [...recurrence.values()] };

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const row = (name: string, pick: (r: (typeof runs)[number]) => unknown) => `<tr><th scope="row">${esc(name)}</th>${runs.map((r) => `<td>${esc(pick(r))}</td>`).join('')}</tr>`;
const table = (caption: string, rows: string[]) =>
  `<h2>${esc(caption)}</h2><div class="scroll"><table><thead><tr><th>Measure</th>${runs.map((_, i) => `<th>Execution ${i + 1}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const usd = (n: number | null) => (n === null ? 'n/a' : `$${n.toFixed(4)}`);
const sec = (ms: number) => `${Math.round(ms / 1000)} s`;
const rep = (r: { failures: number; reproduced: number; notReproduced: number; notAttempted: number }) => `${r.reproduced}/${r.failures} reproduced, ${r.notReproduced} not, ${r.notAttempted} not attempted`;
const phaseNames = [...new Set(runs.flatMap((r) => r.phases.map((p) => p.name)))];
const phaseOf = (r: (typeof runs)[number], n: string) => r.phases.find((p) => p.name === n);

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Benchmark comparison</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:24px auto;max-width:1100px;padding:0 16px;color:#1c1c1c}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}thead th{background:#f2f2f2}.scroll{overflow-x:auto}</style></head><body>
<h1>Hybrid benchmark comparison</h1>
<p>Not scored against any answer key. "Findings" are what the framework reported; they are not verified true defects.</p>
<ul>${Object.entries(meta).map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul>
${table('Executions', [row('Id', (r) => r.id), row('Label', (r) => r.label), row('Model', (r) => r.model), row('Status', (r) => `${r.status}: ${r.stopReason}`), row('Exploration stopped because', (r) => r.explorationStop)])}
<p>${runs.map((r, i) => `<a href="${esc(r.reportHtml)}">Full report, execution ${i + 1}</a>`).join(' · ')}</p>
${table('Findings by discovery source', [
  row('Independent AI', (r) => r.findings.independentAi),
  row('Independent Playwright', (r) => r.findings.independentPlaywright),
  row('Overlapping', (r) => r.findings.overlapping),
  row('AI only', (r) => r.findings.aiOnly),
  row('Playwright only', (r) => r.findings.playwrightOnly),
  row('Additional from reinvestigation', (r) => r.findings.additionalFromReinvestigation),
  row('Confirmed by reinvestigation', (r) => r.findings.confirmedByReinvestigation),
  row('Confirmed (total)', (r) => r.findings.confirmed),
  row('Suspected (total)', (r) => r.findings.suspected),
  row('Confirmed: AI / Playwright / both / assisted', (r) => Object.values(r.findings.confirmedByDiscovery).join(' / ')),
])}
${table('Coverage', [
  row('Requirements with an AI verdict', (r) => `${r.coverage.requirementsByAi}/${r.coverage.requirementsTotal}`),
  row('Requirements with a Playwright verdict', (r) => `${r.coverage.requirementsByPlaywright}/${r.coverage.requirementsTotal}`),
  row('Requirements combined', (r) => `${r.coverage.requirementsCombined}/${r.coverage.requirementsTotal}`),
  row('Requirements with no verdict', (r) => r.coverage.notCovered.join(', ') || 'none'),
  row('Criteria: total / AI / Playwright / combined / independently verified', (r) => [r.coverage.criteria.criteria, r.coverage.criteria.ai, r.coverage.criteria.deterministic, r.coverage.criteria.combined, r.coverage.criteria.independentlyVerified].join(' / ')),
  row('AI desktop: actions, checks, requirements', (r) => Object.values(r.viewport.ai.desktop).join(', ')),
  row('AI mobile: actions, checks, requirements', (r) => Object.values(r.viewport.ai.mobile).join(', ')),
  row('Playwright results desktop / mobile', (r) => `${r.viewport.playwright.desktopResults} / ${r.viewport.playwright.mobileResults}`),
])}
${table('Reproduction, effort and cost', [
  row('AI failures', (r) => rep(r.reproduction.ai)),
  row('Playwright failures', (r) => rep(r.reproduction.playwright)),
  row('Actions: exploration / reinvestigation / Playwright steps', (r) => Object.values(r.actions).join(' / ')),
  row('Tokens in / out', (r) => `${r.tokens.input} / ${r.tokens.output}`),
  row('Duration', (r) => sec(r.durationMs)),
  ...phaseNames.map((n) => row(`Phase ${n}: cost, time, calls`, (r) => (phaseOf(r, n) ? `${usd(phaseOf(r, n)!.costUsd)}, ${sec(phaseOf(r, n)!.durationMs)}, ${phaseOf(r, n)!.calls}` : 'not run'))),
  row('API cost', (r) => usd(r.costUsd)),
  row('Cost per confirmed finding', (r) => usd(r.costPerConfirmedDefectUsd)),
  row('Discrepancies: raised / investigated by AI / resolved / open', (r) => [r.discrepancies.raised, r.discrepancies.investigated, r.discrepancies.resolved, r.discrepancies.open].join(' / ')),
  row('Screenshots', (r) => r.screenshots),
])}
<h2>Check-backed findings across executions</h2>
<div class="scroll"><table><thead><tr><th>Finding</th><th>Seen in execution</th></tr></thead><tbody>${summary.recurrence.map((r) => `<tr><td>${esc(r.title)}</td><td>${r.seenIn.join(', ')}</td></tr>`).join('')}</tbody></table></div>
${runs
  .map(
    (r, i) =>
      `<h2>All findings, execution ${i + 1}</h2><div class="scroll"><table><thead><tr><th>Id</th><th>Status</th><th>Source</th><th>Finding</th><th>Observed</th></tr></thead><tbody>${r.defects.map((d) => `<tr><td>${esc(d.id)}</td><td>${esc(d.status)}</td><td>${esc(d.discovery)}</td><td>${esc(d.title)}</td><td>${esc(d.actual)}</td></tr>`).join('')}</tbody></table></div>`,
  )
  .join('')}
</body></html>`;

await mkdir(path.dirname(path.resolve(values.out)), { recursive: true });
await writeFile(`${values.out}.json`, JSON.stringify(summary, null, 2), 'utf8');
await writeFile(`${values.out}.html`, html, 'utf8');
console.log(`Wrote ${values.out}.html and .json for ${runs.length} execution(s).`);
