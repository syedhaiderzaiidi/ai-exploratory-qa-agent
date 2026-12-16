import type { CaseResult, RegressionReport } from './runner.ts';
import type { Status } from './verdict.ts';

const STATUSES: Status[] = ['Pass', 'Fail', 'Blocked', 'Inconclusive'];

export function metrics(report: RegressionReport) {
  const results = report.results;
  const sum = (f: (r: CaseResult) => number) => results.reduce((s, r) => s + f(r), 0);
  const count = Object.fromEntries(STATUSES.map((s) => [s, results.filter((r) => r.status === s).length])) as Record<Status, number>;
  const total = report.suite.cases;
  const executed = results.filter((r) => r.executed).length;
  const pct = (n: number) => (total ? Math.round((n / total) * 1000) / 10 : 0);
  return {
    total,
    executed,
    executionCoveragePct: pct(executed),
    /** Share of cases that reached Pass or Fail on a local check. */
    determinedPct: pct(count.Pass + count.Fail),
    count,
    modelCalls: sum((r) => r.calls),
    inputTokens: sum((r) => r.inputTokens),
    outputTokens: sum((r) => r.outputTokens),
    costUsd: Math.round(sum((r) => r.costUsd) * 1e6) / 1e6,
    durationSeconds: Math.round(report.durationMs / 1000),
    screenshots: sum((r) => r.screenshots.length),
  };
}

export interface Defect {
  id: string;
  kind: 'failed-test-case' | 'observed-by-model';
  caseId: string;
  title: string;
  steps: string;
  expected: string;
  actual: string;
  screenshots: string[];
}

export function defects(report: RegressionReport): Defect[] {
  const failed = report.results
    .filter((r) => r.status === 'Fail')
    .map((r) => ({
      kind: 'failed-test-case' as const,
      caseId: r.id,
      title: r.title,
      steps: `${r.preconditions}\n${r.steps}`,
      expected: r.expected,
      actual: r.actual,
      screenshots: r.screenshots,
    }));
  const noted = report.additionalDefects.map((d) => ({
    kind: 'observed-by-model' as const,
    caseId: d.caseId,
    title: d.title,
    steps: `Seen while running ${d.caseId}; not independently verified.`,
    expected: d.expected,
    actual: d.actual,
    screenshots: d.screenshot ? [d.screenshot] : [],
  }));
  return [...failed, ...noted].map((d, i) => ({ id: `DEF-${String(i + 1).padStart(3, '0')}`, ...d }));
}

export function summaryMarkdown(report: RegressionReport): string {
  const m = metrics(report);
  return [
    `# Executive summary — ${report.suite.title}`,
    '',
    `- Run status: **${report.status}** (${report.stopReason})`,
    `- Results: ${STATUSES.map((s) => `${s} ${m.count[s]}`).join(' · ')} of ${m.total}`,
    `- Execution coverage: ${m.executed}/${m.total} (${m.executionCoveragePct}%); Pass or Fail reached: ${m.determinedPct}%`,
    `- Defects: ${defects(report).length} (${m.count.Fail} failed cases, ${report.additionalDefects.length} unverified observations)`,
    `- Cost: $${m.costUsd.toFixed(4)} of $${report.budgetUsd.toFixed(2)}; ${m.modelCalls} model calls; ${m.inputTokens} input and ${m.outputTokens} output tokens`,
    `- Duration: ${m.durationSeconds} s; screenshots: ${m.screenshots}; manual re-authentications: ${report.reauthentications}`,
    `- Agent ${report.agentVersion}, model ${report.model}, ${report.browser}, read-only ${report.readOnly ? 'on' : 'off'}`,
    '',
    'A Pass or Fail rests on a local check the model chose. Review the checks and screenshots before treating a result as confirmed: the model can choose a check that does not measure what the case means.',
    '',
  ].join('\n');
}

export function reportMarkdown(report: RegressionReport): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  return [
    summaryMarkdown(report),
    '## Results',
    '',
    '| ID | Title | Result | Reason |',
    '|---|---|---|---|',
    ...report.results.map((r) => `| ${r.id} | ${cell(r.title)} | ${r.status} | ${cell(r.why)} |`),
    '',
    ...report.results.flatMap((r) => [
      `### ${r.id} — ${r.title}: ${r.status}`,
      '',
      `**Preconditions:** ${r.preconditions}`,
      '',
      `**Steps:** ${r.steps}`,
      '',
      `**Expected:** ${r.expected}`,
      '',
      `**Actual:**\n${r.actual}`,
      '',
      r.screenshots.map((s) => `![${r.id}](screenshots/${s})`).join('\n'),
      '',
    ]),
    '## Requests the guard refused',
    '',
    ...(report.blockedRequests.length ? report.blockedRequests.map((b) => `- ${b.caseId}: ${b.method} ${b.url} (${b.reason})`) : ['None.']),
    ...(report.blockedByOrigin.length ? ['', '## Requests to unlisted hosts', '', ...report.blockedByOrigin.map((b) => `- ${b}`)] : []),
    '',
  ].join('\n');
}

export function defectMarkdown(d: Defect): string {
  return [
    `# ${d.id}: ${d.title}`,
    '',
    `- Source: ${d.kind === 'failed-test-case' ? `failed test case ${d.caseId}` : `model observation during ${d.caseId} (unverified)`}`,
    '',
    `## Steps\n${d.steps}`,
    '',
    `## Expected\n${d.expected}`,
    '',
    `## Actual\n${d.actual}`,
    '',
    ...d.screenshots.map((s) => `![evidence](../screenshots/${s})`),
    '',
  ].join('\n');
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Self-contained: screenshots are embedded as data URIs. */
export function reportHtml(report: RegressionReport, images: Record<string, string> = {}): string {
  const m = metrics(report);
  const shots = (names: string[]) => names.filter((n) => images[n]).map((n) => `<figure><img alt="${esc(n)}" src="${images[n]}"><figcaption>${esc(n)}</figcaption></figure>`).join('');
  const pre = (s: string) => `<p class="pre">${esc(s)}</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Regression report ${esc(report.id)}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:1000px;margin:24px auto;padding:0 16px;color:#172033}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #d5dae3;padding:6px 8px;text-align:left}
details{border:1px solid #d5dae3;border-radius:8px;padding:8px 14px;margin:10px 0}img{max-width:100%;border:1px solid #ccd}figure{margin:8px 0}
.pre{white-space:pre-wrap}.Pass{color:#146c2e}.Fail{color:#b3261e}.Blocked{color:#8a5a00}.Inconclusive{color:#4a5568}</style></head><body>
<h1>Regression report: ${esc(report.suite.title)}</h1>
<p>${esc(report.status)}: ${esc(report.stopReason)}</p>
<p>${STATUSES.map((s) => `<b class="${s}">${s} ${m.count[s]}</b>`).join(' · ')} · executed ${m.executed}/${m.total} · $${m.costUsd.toFixed(4)} · ${m.inputTokens + m.outputTokens} tokens · ${m.durationSeconds} s</p>
<p>Agent ${esc(report.agentVersion)} · ${esc(report.model)} · ${esc(report.browser)} · read-only ${report.readOnly ? 'on' : 'off'} · ${esc(report.startedAt)}</p>
<table><thead><tr><th>ID</th><th>Title</th><th>Result</th><th>Reason</th></tr></thead><tbody>
${report.results.map((r) => `<tr><td><a href="#${esc(r.id)}">${esc(r.id)}</a></td><td>${esc(r.title)}</td><td class="${r.status}">${r.status}</td><td>${esc(r.why)}</td></tr>`).join('\n')}
</tbody></table>
${report.results
  .map(
    (r) => `<details id="${esc(r.id)}" ${r.status === 'Fail' ? 'open' : ''}><summary><b>${esc(r.id)}</b> ${esc(r.title)} — <span class="${r.status}">${r.status}</span></summary>
<h4>Preconditions</h4>${pre(r.preconditions)}<h4>Steps</h4>${pre(r.steps)}<h4>Expected</h4>${pre(r.expected)}<h4>Actual</h4>${pre(r.actual)}
<h4>Actions</h4><ol>${r.actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>${shots(r.screenshots)}</details>`,
  )
  .join('\n')}
<h2>Defects</h2>
${
  defects(report)
    .map((d) => `<h3>${d.id}: ${esc(d.title)}</h3><p>${d.kind === 'failed-test-case' ? 'Failed test case' : 'Unverified model observation'} ${esc(d.caseId)}</p><h4>Expected</h4>${pre(d.expected)}<h4>Actual</h4>${pre(d.actual)}`)
    .join('\n') || '<p>None.</p>'
}
</body></html>`;
}
