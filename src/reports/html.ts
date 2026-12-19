import type { DefectReport, EvidenceView, ExecutionReport, ExecutiveReport, ImageRef } from './model.ts';

/**
 * Self-contained HTML: no scripts, no external resources. Pictures are embedded
 * as data URIs when the caller supplies them; otherwise they point at the
 * dashboard that served the report. Click-to-enlarge uses `:target`, so it works
 * without scripting and prints cleanly.
 */

export interface HtmlOptions {
  /** Picture bytes by `ImageRef.url`, as data URIs. */
  images?: Map<string, string>;
}

export const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const CSS = `
:root{--ink:#152033;--muted:#586379;--line:#dde2eb;--brand:#1f4fd1;--navy:#0f1d3d;--good:#146c43;--good-bg:#e3f4ea;--bad:#a1161b;--bad-bg:#fde4e4;--warn:#8a5300;--warn-bg:#fff2d9;--info:#1b3f9e;--info-bg:#e5edfd;--crit:#7a1020}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 'Segoe UI',system-ui,-apple-system,Roboto,Arial,sans-serif;color:var(--ink);background:#f4f6fa}
.page{max-width:980px;margin:0 auto;padding:24px 20px 48px}
header.top{background:var(--navy);color:#fff;border-radius:10px;padding:18px 22px;margin-bottom:18px}
header.top .eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#aebfe8}
header.top h1{margin:4px 0 8px;font-size:22px;line-height:1.25}
header.top .meta{font-size:13px;color:#c9d6f5}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.badge{display:inline-block;border-radius:5px;padding:1px 9px;font-size:12px;font-weight:600;background:#eef1f6;color:#3a4459}
.badge.good{background:var(--good-bg);color:var(--good)}.badge.bad{background:var(--bad-bg);color:var(--bad)}.badge.warn{background:var(--warn-bg);color:var(--warn)}.badge.info{background:var(--info-bg);color:var(--info)}.badge.crit{background:var(--crit);color:#fff}
section{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 20px 16px;margin-bottom:14px;break-inside:avoid-page}
section>h2{font-size:15px;margin:0 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:14px 0 6px}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--muted);width:210px}
table.grid th{width:auto;font-size:12px;text-transform:uppercase;letter-spacing:.03em;background:#f6f8fc}
td.num{text-align:right;font-variant-numeric:tabular-nums}
.notice{background:var(--info-bg);border-left:4px solid var(--brand);padding:8px 12px;border-radius:4px;font-size:13.5px;margin:8px 0}
.warnbox{background:var(--warn-bg);border-left:4px solid var(--warn);padding:8px 12px;border-radius:4px;font-size:13.5px;margin:8px 0}
.na{color:#5b6477;font-style:italic}
ol,ul{margin:4px 0 4px 20px;padding:0}li{margin:2px 0}
pre{background:#0f1729;color:#e6ebf5;padding:10px 12px;border-radius:8px;overflow:auto;font:12px/1.45 Consolas,ui-monospace,monospace;white-space:pre-wrap;word-break:break-word;margin:6px 0}
code{font:12.5px Consolas,ui-monospace,monospace;background:#eef1f6;padding:1px 5px;border-radius:4px}
.ea{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:8px 0;break-inside:avoid}
figure{margin:0}figure img{display:block;width:100%;height:auto;max-height:340px;object-fit:contain;background:#f2f4f8;border:1px solid var(--line);border-radius:6px}
figcaption{font-size:12px;color:var(--muted);margin-top:3px}
a.zoom{display:block;cursor:zoom-in}
.lightbox{display:none;position:fixed;inset:0;background:rgba(10,16,32,.82);z-index:20;padding:3vh 3vw;align-items:center;justify-content:center}
.lightbox:target{display:flex}.lightbox img{max-width:94vw;max-height:90vh;background:#fff}
.lightbox a.close{position:absolute;top:14px;right:22px;color:#fff;font-size:15px;text-decoration:underline}
.kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}
.kpi{border:1px solid var(--line);border-radius:8px;padding:9px 12px}.kpi b{display:block;font-size:20px}.kpi span{font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}.kpi small{display:block;color:var(--muted);font-size:12px}
.bar{display:flex;height:12px;border-radius:6px;overflow:hidden;background:#eef1f6;gap:2px;margin:6px 0}.bar i{display:block}
.legend{font-size:12.5px;color:var(--muted)}
footer{font-size:12px;color:var(--muted);text-align:center;margin-top:20px}
h2.toc-title{font-size:15px}
@media (max-width:640px){.ea,.pair{grid-template-columns:1fr}th{width:130px}}
@media print{body{background:#fff}.page{padding:0;max-width:none}section{border-color:#ccc;box-shadow:none}.lightbox{display:none!important}pre{white-space:pre-wrap}a{color:inherit;text-decoration:none}figure img{max-height:260px}.defect{break-before:page}}
`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>${CSS}</style></head><body><div class="page">${body}</div></body></html>`;
}

const na = (v: string) => (v === 'Not recorded' || v === 'Unavailable' ? `<span class="na">${esc(v)}</span>` : esc(v));
const list = (items: string[], ordered = false) => (items.length ? `<${ordered ? 'ol' : 'ul'}>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>` : '<p class="na">Not recorded</p>');

const SEV_CLASS: Record<string, string> = { critical: 'crit', high: 'bad', medium: 'warn', low: 'info' };
const STATE_CLASS: Record<string, string> = { 'reproduced-verified': 'good', 'human-accepted': 'good', 'awaiting-review': 'warn', inconclusive: 'warn', rejected: '', duplicate: '' };
const RESULT_CLASS: Record<string, string> = { passed: 'good', failed: 'bad', inconclusive: 'warn', 'not-applicable': '' };

function image(ref: ImageRef | undefined, opts: HtmlOptions, anchor: string): string {
  if (!ref) return '';
  const embedded = opts.images?.get(ref.url);
  const src = embedded ?? ref.url;
  const note = opts.images && !embedded ? '<figcaption class="na">Picture not embedded; it is served by the dashboard that produced this report.</figcaption>' : '';
  return `<figure><a class="zoom" href="#${anchor}"><img src="${esc(src)}" alt="${esc(ref.caption)}"></a><figcaption>${esc(ref.caption)}</figcaption>${note}</figure><div class="lightbox" id="${anchor}"><a class="close" href="#top">Close</a><img src="${esc(src)}" alt="${esc(ref.caption)}"></div>`;
}

function evidence(items: EvidenceView[], opts: HtmlOptions, prefix: string): string {
  if (!items.length) return '<p class="na">No screenshots were kept for this finding.</p>';
  return items
    .map((e, i) => {
      const id = `${prefix}-e${i}`;
      if (e.before && e.after) return `<div class="pair">${image(e.before, opts, `${id}b`)}${image(e.after, opts, `${id}a`)}</div>`;
      return `<div class="pair">${image(e.before ?? e.after ?? e.single, opts, `${id}s`)}</div>`;
    })
    .join('');
}

const safeAnchor = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');

function defectBody(d: DefectReport, opts: HtmlOptions, heading: 'h1' | 'h2'): string {
  const a = safeAnchor(d.id);
  const sev = d.severity.level ? `<span class="badge ${SEV_CLASS[d.severity.level] ?? ''}">${esc(d.severity.label)}</span>` : '<span class="badge">Severity not recorded</span>';
  const v = d.independentVerification;
  return `<header class="top" id="top"><div class="eyebrow">Defect report · ${esc(d.id)}</div><${heading}>${esc(d.title)}</${heading}>
<div class="meta">${esc(d.execution.label)} · run ${esc(d.execution.kind)} ${esc(d.execution.id)} · ${esc(d.execution.startedAt)}</div>
<div class="badges">${sev}<span class="badge">${esc(d.businessPriority.label)}</span><span class="badge ${STATE_CLASS[d.state.id] ?? ''}">${esc(d.state.label)}</span><span class="badge info">${esc(d.discovery.label)}</span></div></header>
<section><h2>Summary</h2><table>
<tr><th>Defect id</th><td><code>${esc(d.id)}</code> (${esc(d.kind)})</td></tr>
<tr><th>Severity</th><td>${esc(d.severity.label)}${d.severity.stored && d.severity.stored !== d.severity.label.toLowerCase() ? ` <span class="na">(recorded as “${esc(d.severity.stored)}”)</span>` : ''}</td></tr>
<tr><th>Business priority</th><td>${na(d.businessPriority.label)}</td></tr>
<tr><th>Verification status</th><td>${esc(d.state.label)}<br><span class="na">${esc(d.state.reason)}</span></td></tr>
<tr><th>Discovery source</th><td>${esc(d.discovery.label)}${d.discovery.detail ? ` · ${esc(d.discovery.detail)}` : ''}${d.discovery.modelConfidence ? ` · model confidence ${esc(d.discovery.modelConfidence)} <span class="na">(confidence is not proof)</span>` : ''}</td></tr>
<tr><th>Business impact</th><td>${na(d.businessImpact)}</td></tr>
<tr><th>Requirement</th><td>${d.requirement ? `<code>${esc(d.requirement.id)}</code> ${na(d.requirement.text)}` : '<span class="na">Not recorded</span>'}</td></tr>
<tr><th>Environment</th><td>${na(d.environment.url)}</td></tr>
<tr><th>Browser / viewport</th><td>${na(d.environment.browser)} · ${na(d.environment.viewport)}</td></tr>
<tr><th>Test account</th><td>${na(d.account)} <span class="na">(alias only; credentials are never included)</span></td></tr>
<tr><th>Execution</th><td>${esc(d.execution.kind)} <code>${esc(d.execution.id)}</code> · target ${esc(d.execution.target)}</td></tr>
${d.occurrences > 1 ? `<tr><th>Occurrences merged</th><td>${d.occurrences}</td></tr>` : ''}
</table></section>
<section><h2>Reproduction</h2>
${d.preconditions.length ? `<h3>Preconditions</h3>${list(d.preconditions)}` : ''}
<h3>Steps</h3>${list(d.steps, true)}
<div class="ea"><div><h3>Expected</h3><p>${na(d.expected)}</p></div><div><h3>Actual</h3><p>${na(d.actual)}</p></div></div></section>
<section><h2>Evidence</h2>${evidence(d.evidence, opts, a)}
${d.console.length ? `<h3>Console</h3><pre>${esc(d.console.join('\n'))}</pre>` : ''}${d.network.length ? `<h3>Network</h3><pre>${esc(d.network.join('\n'))}</pre>` : ''}</section>
<section><h2>Independent verification</h2>
<p>${esc(v.summary)}</p>
<table><tr><th>Status</th><td>${esc(d.verification.label)}</td></tr><tr><th>Reproduced in a fresh session</th><td>${d.verification.reproduced === null ? '<span class="na">Not recorded</span>' : d.verification.reproduced ? 'Yes' : 'No'}</td></tr><tr><th>Reproducible evidence</th><td>${d.verification.reproducibleEvidence === null ? '<span class="na">Not recorded</span>' : d.verification.reproducibleEvidence ? 'Steps and screenshot present' : 'Incomplete'}</td></tr></table>
${v.original.length ? `<h3>What the model asserted</h3><ul>${v.original.map((o) => `<li>${esc(o.assertion)} <span class="na">— expected: ${esc(o.expected)}</span></li>`).join('')}</ul>` : ''}
${v.checks.length ? `<h3>Checks that judged it</h3><table class="grid"><thead><tr><th>Source</th><th>Outcome</th><th>Assertion</th><th>Expected</th></tr></thead><tbody>${v.checks.map((c) => `<tr><td>${c.source === 'independent' ? 'Independent check' : 'Replay of the model’s own steps'}</td><td>${esc(c.outcome)}${c.reproduced === true ? ' (reproduced)' : ''}</td><td>${esc(c.assertion)}${c.weaknesses.length ? `<br><span class="na">Weak: ${esc(c.weaknesses.join('; '))}</span>` : ''}</td><td>${esc(c.expected)}</td></tr>`).join('')}</tbody></table>` : '<p class="na">No second check exists for this defect.</p>'}
</section>
<section><h2>Reproduction script</h2><p>${esc(d.reproduction.note)}</p>${d.reproduction.suggestedFile ? `<p>Suggested file: <code>${esc(d.reproduction.suggestedFile)}</code></p>` : ''}<pre>${esc(d.reproduction.script)}</pre></section>
${d.review.length ? `<section><h2>Review history</h2><ul>${d.review.map((r) => `<li>${esc(r.at)} — ${esc(r.action)}${r.classification ? ` as ${esc(r.classification)}` : ''}${r.duplicateOf ? ` of ${esc(r.duplicateOf)}` : ''}${r.note ? `: ${esc(r.note)}` : ''}</li>`).join('')}</ul></section>` : ''}
${d.notRecorded.length ? `<div class="warnbox">Not recorded for this defect: ${esc(d.notRecorded.join(', '))}.</div>` : ''}`;
}

export function renderDefectHtml(d: DefectReport, opts: HtmlOptions = {}): string {
  return page(`${d.id} — ${d.title}`, `${defectBody(d, opts, 'h1')}<footer>Generated ${esc(d.generatedAt)} by AI Exploratory QA Agent. A defect report records what was observed; it does not decide whether to release.</footer>`);
}

/* ---------- executive ---------- */

const TONE = ['#2e9e6a', '#d2423f', '#e3a21a', '#3b6fe0', '#9aa5b8', '#7a1020', '#1f8a9e', '#7b5ea7'];
const SEV_COLORS = ['#7a1020', '#d2423f', '#e3a21a', '#3b6fe0', '#9aa5b8'];
const COV_COLORS = ['#2e9e6a', '#d2423f', '#e3a21a', '#c9a227', '#3b6fe0', '#9aa5b8'];
const LIFE_COLORS = ['#3b6fe0', '#1f8a9e', '#2e9e6a', '#e3a21a', '#7b5ea7', '#9aa5b8', '#5b6477', '#d2423f'];

function bar(items: Array<{ label: string; count: number }>, colors: string[] = TONE): string {
  const total = items.reduce((s, i) => s + i.count, 0);
  if (!total) return '<p class="na">Nothing recorded.</p>';
  return `<div class="bar" role="img" aria-label="${esc(items.map((i) => `${i.label} ${i.count}`).join(', '))}">${items.filter((i) => i.count).map((i) => `<i style="flex-grow:${i.count};background:${colors[items.indexOf(i) % colors.length]}"></i>`).join('')}</div><div class="legend">${items.map((i) => `<span style="white-space:nowrap"><b style="color:${colors[items.indexOf(i) % colors.length]}">■</b> ${esc(i.label)} ${i.count}</span>`).join(' &nbsp; ')}</div>`;
}

function executiveBody(e: ExecutiveReport, heading: 'h1' | 'h2'): string {
  const t = e.trust;
  return `<header class="top" id="top"><div class="eyebrow">Executive summary · quality of one execution</div><${heading}>${esc(e.execution.label)}</${heading}>
<div class="meta">${esc(e.execution.kind === 'hybrid' ? 'Hybrid execution' : 'Run')} · ${esc(e.execution.status)} · ${esc(e.execution.target)} · ${esc(e.execution.startedAt)}<br>${esc(e.execution.provider)} · ${esc(e.execution.model)}</div>
<div class="badges"><span class="badge ${RESULT_CLASS[t.result] ?? ''}">Agent reliability: ${esc(t.resultLabel)}</span><span class="badge info">${e.basis === 'benchmark' ? 'Benchmark metrics' : 'Live exploratory metrics'}</span></div></header>
<section><h2>Headline</h2><p><b>${esc(e.summary.headline)}</b></p><ul>${e.summary.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
<div class="notice"><b>This is not a release decision.</b> ${esc(e.scopeNotice)}</div>
<p class="legend">${esc(e.basisNote)}</p></section>
<section><h2>Key figures</h2><div class="kpis">${e.figures.map((f) => `<div class="kpi"><span>${esc(f.label)}</span><b>${na(f.value)}</b>${f.note ? `<small>${esc(f.note)}</small>` : ''}</div>`).join('')}</div></section>
<section><h2>Agent reliability gates</h2><p>${esc(t.summary)}</p><table class="grid"><thead><tr><th>Gate</th><th>Requirement</th><th>Measured</th><th>Result</th><th>Why</th></tr></thead><tbody>${t.gates.map((g) => `<tr><td>${esc(g.label)}${g.critical ? ' <span class="badge crit">critical</span>' : ''}</td><td>${esc(g.requirement)}</td><td class="num">${na(g.measured)}</td><td><span class="badge ${RESULT_CLASS[g.result] ?? ''}">${esc(g.resultLabel)}</span></td><td>${esc(g.detail)}</td></tr>`).join('')}</tbody></table></section>
<section><h2>Findings</h2><h3>By severity (standing findings)</h3>${bar(e.severity, SEV_COLORS)}<p class="legend">Weights: ${esc(e.weights)}</p><h3>By lifecycle state</h3>${bar(e.lifecycle, LIFE_COLORS)}
${e.attention.length ? `<h3>Critical and high findings to read first</h3><table class="grid"><thead><tr><th>Id</th><th>Finding</th><th>Severity</th><th>State</th><th>Requirement</th></tr></thead><tbody>${e.attention.map((a) => `<tr><td><code>${esc(a.id)}</code></td><td>${esc(a.title)}</td><td>${esc(a.severity)}</td><td>${esc(a.state)}</td><td>${esc(a.requirement)}</td></tr>`).join('')}</tbody></table>` : '<p class="na">No critical or high finding stands.</p>'}</section>
<section><h2>Coverage</h2><h3>All requirements</h3>${bar(e.coverage.byStatus, COV_COLORS)}<h3>Critical workflows (${esc(e.coverage.criticalCovered)} covered)</h3>${bar(e.coverage.critical, COV_COLORS)}
${e.gaps.length ? `<h3>Where to look first</h3><table class="grid"><thead><tr><th>Requirement</th><th>Status</th><th>Why it ranks here</th><th>Priority</th></tr></thead><tbody>${e.gaps.map((g) => `<tr><td><code>${esc(g.id)}</code> ${esc(g.text)}</td><td>${esc(g.status)}</td><td>${esc(g.reason)}</td><td class="num">${g.priority}</td></tr>`).join('')}</tbody></table>` : ''}</section>
<section><h2>Cost and time</h2><table><tr><th>Cost</th><td>${na(e.cost.total)}</td></tr><tr><th>Cost per accepted defect</th><td>${na(e.cost.perAcceptedDefect)}</td></tr><tr><th>Duration</th><td>${na(e.cost.duration)}</td></tr><tr><th>Tokens</th><td>${na(e.cost.tokens)}</td></tr></table></section>
${e.summary.caveats.length ? `<section><h2>What these figures cannot tell you</h2><ul>${e.summary.caveats.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></section>` : ''}`;
}

export function renderExecutiveHtml(e: ExecutiveReport): string {
  return page(`Executive summary — ${e.execution.label}`, `${executiveBody(e, 'h1')}<footer>Generated ${esc(e.generatedAt)} by AI Exploratory QA Agent from stored execution data. Figures that were not recorded are shown as Unavailable.</footer>`);
}

export function renderExecutionHtml(r: ExecutionReport, opts: HtmlOptions = {}): string {
  const e = r.executive;
  const toc = r.defects.map((d) => `<li><a href="#d-${safeAnchor(d.id)}">${esc(d.id)}</a> — ${esc(d.title)} <span class="na">(${esc(d.severity.label)}, ${esc(d.state.label)})</span></li>`).join('');
  const defects = r.defects.map((d) => `<div class="defect" id="d-${safeAnchor(d.id)}">${defectBody(d, opts, 'h2').replace('<header class="top" id="top">', '<header class="top">')}</div>`).join('');
  const aside = r.setAside.length ? `<section><h2>Set aside (${r.setAside.length})</h2><p>Rejected by a reviewer or recorded as a duplicate. Listed so nothing disappears.</p><table class="grid"><thead><tr><th>Id</th><th>Finding</th><th>State</th><th>Why</th></tr></thead><tbody>${r.setAside.map((s) => `<tr><td><code>${esc(s.id)}</code></td><td>${esc(s.title)}</td><td>${esc(s.state)}</td><td>${esc(s.reason)}</td></tr>`).join('')}</tbody></table></section>` : '';
  return page(`Defect report — ${e.execution.label}`, `${executiveBody(e, 'h1')}<section><h2>Defects (${r.defects.length})</h2>${toc ? `<ol>${toc}</ol>` : '<p class="na">No defects recorded.</p>'}</section>${defects}${aside}<footer>Generated ${esc(r.generatedAt)} by AI Exploratory QA Agent. Screenshots are the originals captured during the execution.</footer>`);
}
