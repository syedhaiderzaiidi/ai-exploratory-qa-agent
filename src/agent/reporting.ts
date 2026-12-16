import type { Finding, RunReport } from '../shared/schemas.ts';

/** Exports suitable for pasting into Jira / Azure DevOps or archiving. */

export function toJson(report: RunReport): string {
  return JSON.stringify(report, null, 2);
}

const CLASS_LABEL: Record<Finding['classification'], string> = {
  'confirmed-defect': 'Confirmed defect',
  'suspected-defect': 'Suspected defect',
  'accessibility-violation': 'Accessibility violation',
  'usability-concern': 'Usability concern',
  'automation-failure': 'Automation failure',
  'environment-issue': 'Environment issue',
  inconclusive: 'Inconclusive observation',
  observation: 'Observation',
  'blocked-test': 'Blocked test',
};

function md(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Reports written before accounts were recorded can only point at the run label. */
function accountText(f: Finding, label?: string): string {
  if (f.account) return `${f.account.alias} — ${f.account.role}`;
  return label ? `not recorded (run label: ${label})` : 'not recorded';
}

function stepsNote(f: Finding): string {
  if (f.stepsVerified === undefined) return '';
  return f.stepsVerified ? 'These exact steps were replayed in a fresh session and failed the same way.' : 'These steps have not been verified by a replay.';
}

export function findingToMarkdown(f: Finding, screenshotBase = 'screenshots/', runLabel?: string): string {
  const lines = [
    `### ${f.id} — ${f.title}`,
    '',
    '| Field | Value |',
    '|---|---|',
    `| Classification | ${CLASS_LABEL[f.classification]} |`,
    `| Test account | ${md(accountText(f, runLabel))} |`,
    `| Severity | ${f.severity} |`,
    `| Suggested priority | ${f.priority} |`,
    `| Confidence | ${f.confidence} |`,
    `| Verification | ${f.verificationStatus} |`,
    `| Requirement | ${f.requirementId ?? '—'} |`,
    `| Application URL | ${md(f.applicationUrl)} |`,
    `| Browser / viewport | ${f.browser} · ${f.viewport.width}×${f.viewport.height} |`,
    `| Executed | ${f.timestamp} |`,
    ...(f.discoverySource ? [`| Discovered by | ${f.discoverySource} |`] : []),
    ...(f.validationMethod ? [`| Validation method | ${md(f.validationMethod)} |`] : []),
    ...(f.basis ? [`| Expectation | ${f.basis === 'explicit' ? 'stated in a requirement' : 'inferred (not a written requirement)'} |`] : []),
    ...(f.evidenceQuality ? [`| Evidence quality | ${f.evidenceQuality} |`] : []),
    ...(f.viewportName ? [`| Viewport(s) | ${f.viewportName} |`] : []),
    ...(f.occurrences && f.occurrences > 1 ? [`| Occurrences | ${f.occurrences}${f.relatedFindings?.length ? ` (merged: ${f.relatedFindings.join(', ')})` : ''} |`] : []),
    '',
    `**Description.** ${f.description}`,
    ...(f.businessImpact ? ['', `**Business impact.** ${f.businessImpact}`] : []),
    '',
  ];
  if (f.preconditions.length) lines.push('**Preconditions**', '', ...f.preconditions.map((p) => `- ${p}`), '');
  if (f.reproductionSteps.length) {
    lines.push('**Steps to reproduce**', '', ...f.reproductionSteps.map((s, i) => `${i + 1}. ${s}`), '');
    if (stepsNote(f)) lines.push(`_${stepsNote(f)}_`, '');
  }
  lines.push(`**Expected result.** ${f.expectedResult}`, '', `**Actual result.** ${f.actualResult}`, '');
  if (f.consoleErrors.length) lines.push('**Console errors**', '', '```text', ...f.consoleErrors, '```', '');
  if (f.networkErrors.length) lines.push('**Network errors**', '', '```text', ...f.networkErrors, '```', '');
  for (const e of f.evidence ?? []) {
    lines.push(`**Step ${e.step}: ${md(e.caption)}**`, '');
    if (e.before) lines.push(`Before: ![Before step ${e.step}](${screenshotBase}${e.before})`, '');
    if (e.after) lines.push(`After: ![After step ${e.step}](${screenshotBase}${e.after})`, '');
  }
  if (f.screenshot) lines.push(`**Screenshot.** ![${f.id}](${screenshotBase}${f.screenshot})`, '');
  return lines.join('\n');
}

export function toMarkdown(report: RunReport): string {
  const s = report.summary;
  const order: Finding['classification'][] = ['confirmed-defect', 'suspected-defect', 'accessibility-violation', 'usability-concern', 'automation-failure', 'environment-issue', 'blocked-test', 'inconclusive', 'observation'];
  const findings = [...report.findings].sort((a, b) => order.indexOf(a.classification) - order.indexOf(b.classification));
  return [
    `# Exploratory test report — ${report.label ?? report.id}`,
    '',
    `- Run ID: \`${report.id}\``,
    `- Target: ${report.config.targetUrl}`,
    `- Test account: ${report.account ? `${report.account.alias} — ${report.account.role}` : 'not recorded'}`,
    `- Provider: ${report.provider.label}${report.provider.model ? ` (${report.provider.model})` : ''}${report.provider.live ? '' : ' — no paid inference'}`,
    `- Status: ${report.status}${report.error ? ` — ${report.error}` : ''}`,
    `- Stop reason: ${s.stopReason}`,
    `- Started: ${report.startedAt} · Duration: ${((report.durationMs ?? 0) / 1000).toFixed(1)} s`,
    `- Environment: ${report.environment.browser}, Playwright ${report.environment.playwright}, Node ${report.environment.node}`,
    '',
    '## Summary',
    '',
    '| Scenarios attempted | Passed | Failed | Blocked | Confirmed defects | Suspected defects | Requirement coverage |',
    '|---|---|---|---|---|---|---|',
    `| ${s.scenariosAttempted} | ${s.passed} | ${s.failed} | ${s.blocked} | ${s.confirmedDefects} | ${s.suspectedDefects} | ${s.requirementsCovered}/${s.requirementsTotal} (${s.coveragePct}%) |`,
    '',
    `Usage: ${report.usage.mock ? 'deterministic harness, $0.00 (no provider calls)' : `${report.usage.calls} calls, ${report.usage.inputTokens} input / ${report.usage.outputTokens} output tokens, actual $${report.usage.actualCostUsd.toFixed(4)} (reserved upper bound $${report.usage.estimatedCostUsd.toFixed(4)})`}`,
    '',
    ...v2Section(report),
    '## Scenarios',
    '',
    '| ID | Scenario | Requirements | Status | Checks |',
    '|---|---|---|---|---|',
    ...report.scenarios.map((x) => `| ${x.planItemId} | ${md(x.title)} | ${x.requirementIds.join(', ')} | ${x.status} | ${x.checks} |`),
    '',
    '## Findings',
    '',
    ...(findings.length ? findings.map((f) => findingToMarkdown(f, 'screenshots/', report.label)) : ['No findings.']),
  ].join('\n');
}

/** Coverage per viewport, audits and guards (version-2 runs only). */
function v2Section(report: RunReport): string[] {
  const v = report.v2;
  if (!v) return [];
  const u = report.usage;
  const statuses = ['fully-validated', 'partially-validated', 'interacted', 'visited', 'failed', 'inconclusive', 'blocked', 'untested'];
  const lines = [
    '## Coverage and audits',
    '',
    `Strategy: ${v.strategy}. Viewports: ${v.viewports.join(', ')}. A requirement counts as fully validated only with a strong passing check plus a second data variation, path or technique; responsive coverage is never inferred from desktop.`,
    '',
    `| Viewport | ${statuses.join(' | ')} |`,
    `|---|${statuses.map(() => '---').join('|')}|`,
    ...Object.entries(v.coverageTotals).map(([vp, t]) => `| ${vp} | ${statuses.map((x) => t[x] ?? 0).join(' | ')} |`),
    '',
    `Audits: ${v.audits.states} page states observed, ${v.audits.axeRuns} axe-core scans${v.audits.errors.length ? `; audit errors: ${v.audits.errors.map(md).join('; ')}` : ''}. Guards: ${v.guards.repeatRefusals} repeated check(s) refused, longest run of unchanged pages ${v.guards.unchangedStreakMax}${v.guards.unchangedStop ? ' (exploration stopped for lack of progress)' : ''}. ${v.mergedDuplicates} duplicate finding(s) merged.`,
  ];
  if (u.byPhase && Object.keys(u.byPhase).length) {
    lines.push('', '| Phase | Calls | Input tokens | Cached input | Output tokens | Cost (USD) |', '|---|---|---|---|---|---|');
    for (const [name, p] of Object.entries(u.byPhase)) lines.push(`| ${name} | ${p.calls} | ${p.inputTokens} | ${p.cacheReadTokens} | ${p.outputTokens} | ${p.costUsd.toFixed(4)} |`);
  }
  lines.push('');
  return lines;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Self-contained HTML report. Screenshots are embedded as data URIs when provided. */
export function toHtml(report: RunReport, screenshots: Record<string, string> = {}): string {
  const s = report.summary;
  const badge = (c: Finding['classification']) => `<span class="b ${c}">${CLASS_LABEL[c]}</span>`;
  const shot = (name: string | undefined, alt: string) => (name && screenshots[name] ? `<figure><img alt="${esc(alt)}" src="${screenshots[name]}"><figcaption>${esc(alt)}</figcaption></figure>` : '');
  const findingHtml = (f: Finding) => `
<article class="finding" id="${esc(f.id)}">
<h3>${esc(f.id)} — ${esc(f.title)} ${badge(f.classification)}</h3>
<dl>
<dt>Test account</dt><dd>${esc(accountText(f, report.label))}</dd>
<dt>Severity</dt><dd>${esc(f.severity)}</dd><dt>Priority</dt><dd>${esc(f.priority)}</dd>
<dt>Confidence</dt><dd>${esc(f.confidence)}</dd><dt>Verification</dt><dd>${esc(f.verificationStatus)}</dd>
<dt>Requirement</dt><dd>${esc(f.requirementId ?? '—')}</dd><dt>URL</dt><dd>${esc(f.applicationUrl)}</dd>
<dt>Browser</dt><dd>${esc(f.browser)} · ${f.viewport.width}×${f.viewport.height}</dd><dt>Executed</dt><dd>${esc(f.timestamp)}</dd>
</dl>
<p>${esc(f.description)}</p>
${f.preconditions.length ? `<h4>Preconditions</h4><ul>${f.preconditions.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
${f.reproductionSteps.length ? `<h4>Steps to reproduce</h4><ol>${f.reproductionSteps.map((p) => `<li>${esc(p)}</li>`).join('')}</ol>${stepsNote(f) ? `<p><em>${stepsNote(f)}</em></p>` : ''}` : ''}
<h4>Expected</h4><p>${esc(f.expectedResult)}</p><h4>Actual</h4><p>${esc(f.actualResult)}</p>
${f.consoleErrors.length ? `<h4>Console errors</h4><pre>${esc(f.consoleErrors.join('\n'))}</pre>` : ''}
${f.networkErrors.length ? `<h4>Network errors</h4><pre>${esc(f.networkErrors.join('\n'))}</pre>` : ''}
${(f.evidence ?? []).map((e) => `<h4>Step ${e.step}: ${esc(e.caption)}</h4><div class="pair">${shot(e.before, `Before step ${e.step}`)}${shot(e.after, `After step ${e.step}`)}</div>`).join('')}
${f.screenshot && screenshots[f.screenshot] ? `<h4>Screenshot</h4><img alt="Screenshot for ${esc(f.id)}" src="${screenshots[f.screenshot]}">` : ''}
</article>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Exploratory test report ${esc(report.id)}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:1000px;margin:24px auto;padding:0 16px;color:#172033}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #d5dae3;padding:6px 8px;text-align:left}
.finding{border:1px solid #d5dae3;border-radius:8px;padding:12px 16px;margin:16px 0}dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px}
dt{font-weight:600}.pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}figure{margin:0}img{max-width:100%;border:1px solid #ccd}pre{background:#f3f5f9;padding:8px;overflow:auto}
.b{font-size:.75rem;padding:2px 8px;border-radius:10px;vertical-align:middle}.confirmed-defect{background:#fde2e1;color:#8a1111}
.suspected-defect{background:#fff1d6;color:#7a4b00}.observation{background:#e3ecfb;color:#1d3f7a}.blocked-test{background:#ececec;color:#333}</style></head>
<body><h1>Exploratory test report</h1>
<p><strong>${esc(report.label ?? report.id)}</strong> · ${esc(report.config.targetUrl)} · ${esc(report.provider.label)} · status ${esc(report.status)}</p>
<table><tr><th>Attempted</th><th>Passed</th><th>Failed</th><th>Blocked</th><th>Confirmed</th><th>Suspected</th><th>Coverage</th></tr>
<tr><td>${s.scenariosAttempted}</td><td>${s.passed}</td><td>${s.failed}</td><td>${s.blocked}</td><td>${s.confirmedDefects}</td><td>${s.suspectedDefects}</td><td>${s.requirementsCovered}/${s.requirementsTotal} (${s.coveragePct}%)</td></tr></table>
<h2>Findings</h2>${report.findings.map(findingHtml).join('') || '<p>No findings.</p>'}
</body></html>`;
}
