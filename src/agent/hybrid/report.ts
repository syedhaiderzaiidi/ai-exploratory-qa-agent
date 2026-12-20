import type { Comparison, FindingKind, HybridReport, Review, TestResult } from '../../shared/hybrid.ts';
import { reviewedCandidates, reviewedDefects, reviewQueue } from './review.ts';

/** Markdown, HTML and JSON exports of a hybrid execution, including any later review decisions. */

export function hybridToJson(report: HybridReport, reviews: Review[] = []): string {
  return JSON.stringify(
    { ...report, review: { decisions: reviews, queue: reviewQueue(report, reviews), defects: reviewedDefects(report, reviews), candidates: reviewedCandidates(report, reviews) } },
    null,
    2,
  );
}

interface Table {
  title: string;
  head: string[];
  rows: string[][];
  empty: string;
}

const money = (n: number) => `$${n.toFixed(4)}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const fmt = (n: number | null) => (n === null ? 'n/a' : n.toFixed(3));

function side(report: HybridReport, c: Comparison, which: 'ai' | 'deterministic'): string {
  const all: TestResult[] = [...report.results.ai, ...report.results.deterministic];
  const mine = all.filter((r) => c[which].resultIds.includes(r.id));
  const shown = mine.find((r) => r.outcome === 'fail') ?? mine[0];
  return shown ? `${c[which].outcome}: ${shown.actual.slice(0, 200)}` : 'not tested';
}

const SECTIONS: Array<[FindingKind, string]> = [
  ['defect', 'Defects and findings'],
  ['accessibility', 'Accessibility findings'],
  ['usability', 'Usability and content findings'],
];

/** One line that lets a reader check that nothing recorded was left out. */
function accounting(report: HybridReport): string[] {
  const ledger = report.findingLedger;
  if (!ledger) return [];
  const n = (d: string) => ledger.filter((e) => e.destination === d).length;
  const entries = new Set(ledger.flatMap((e) => (e.destination === 'finding' ? [e.ref] : []))).size;
  return [`Exploration recorded ${ledger.length} finding(s): ${n('finding')} reported below in ${entries} entries, ${n('check-result') + n('listed-only')} listed as not a problem report, ${n('missing')} missing`];
}

/** The content of both written exports, so they cannot drift apart. */
function tables(report: HybridReport, reviews: Review[]): { facts: string[]; tables: Table[] } {
  const m = report.metrics;
  const t = report.coverage.totals;
  const accuracy = m.accuracy ? `precision ${fmt(m.accuracy.precision)}, recall ${fmt(m.accuracy.recall)}, F1 ${fmt(m.accuracy.f1)} (${m.accuracy.basis})` : m.accuracyNote;
  const incomplete = report.notices.filter((n) => n.startsWith('REPORT INCOMPLETE'));
  const otherNotices = report.notices.filter((n) => !n.startsWith('REPORT INCOMPLETE'));
  return {
    facts: [
      ...incomplete,
      `Execution: ${report.id} · mode ${report.mode} · ${report.status}${report.stopReason ? ` · ${report.stopReason}` : ''}`,
      `Target: ${report.targetUrl} · account ${report.account.alias} (${report.account.role}) · application version ${report.appVersion}`,
      `Sources: ${report.sources.map((s) => `${s.role} ${s.executionId.slice(0, 8)} (${s.label}${s.independent ? '' : ', not independent'})`).join('; ') || 'none'}`,
      ...accounting(report),
      ...otherNotices,
    ],
    tables: [
      {
        title: 'Results',
        head: ['Measure', 'Value'],
        rows: [
          ['Independent AI findings', String(m.aiFindings)],
          ['Independent Playwright findings', String(m.deterministicFindings)],
          ['Found by both', String(m.overlapping)],
          ['Added by verification', String(m.addedByVerification)],
          ['Confirmed unique defects', String(m.confirmedDefects)],
          ['Suspected findings', String(m.suspectedDefects)],
          ...(m.accessibilityFindings === undefined ? [] : [['Accessibility findings', String(m.accessibilityFindings)]]),
          ...(m.usabilityFindings === undefined ? [] : [['Usability and content findings', String(m.usabilityFindings)]]),
          ['Discrepancies identified / resolved / remaining', `${m.discrepancies} / ${m.resolved} / ${m.remaining}`],
          ['Criteria: attempted / AI / deterministic / independently verified / combined', `${t.attempted} / ${t.ai} / ${t.deterministic} / ${t.independentlyVerified} / ${t.combined} of ${t.criteria}`],
          ['Verified criterion coverage', `${m.verifiedCriterionCoveragePct}%`],
          ['Duration', seconds(m.durationMs)],
          ['Tokens (input / output)', `${m.inputTokens} / ${m.outputTokens}`],
          ['API cost', money(m.costUsd)],
          ['API cost per confirmed defect', m.costPerConfirmedDefectUsd === null ? 'n/a' : money(m.costPerConfirmedDefectUsd)],
          ['Savings', `${m.savings.projectedUsd === null ? '' : `projected ${money(m.savings.projectedUsd)}. `}${m.savings.note}`],
          ['Accuracy', accuracy],
        ],
        empty: '',
      },
      {
        title: 'Phases',
        head: ['Phase', 'Status', 'Duration', 'Calls', 'Tokens in / out', 'API cost', 'Note'],
        rows: report.phases.map((p) => [p.name, p.status, seconds(p.durationMs), String(p.calls), `${p.inputTokens} / ${p.outputTokens}`, money(p.costUsd), p.note ?? '']),
        empty: 'No phase ran.',
      },
      {
        title: 'Comparison',
        head: ['Criterion', 'Variant / case / path', 'Category', 'AI', 'Playwright', 'Notes'],
        rows: report.comparisons.map((c) => [c.criterionId, [c.variant, c.testCase, c.path].filter(Boolean).join(', '), c.category, side(report, c, 'ai'), side(report, c, 'deterministic'), c.reasons.join(' ')]),
        empty: 'Nothing to compare.',
      },
      {
        title: 'Acceptance-criterion coverage',
        head: ['Criterion', 'AI', 'Playwright', 'Combined', 'Verified by both', 'Weak or missing'],
        rows: report.coverage.rows.map((r) => [`${r.criterionId}: ${r.text}`, r.ai, r.deterministic, r.combined, r.independentlyVerified ? 'yes' : 'no', [...r.aiWeaknesses, ...r.untested].join(', ')]),
        empty: 'No criteria.',
      },
      {
        title: 'Targeted investigations',
        head: ['Comparison', 'Resolution', 'AI attempts', 'Actions', 'Cost', 'Reason'],
        rows: report.investigations.map((i) => [i.comparisonKey, `${i.resolution} (${i.status})`, String(i.aiAttempts), String(i.actions), money(i.costUsd), i.reason]),
        empty: 'No discrepancy was investigated.',
      },
      {
        title: 'Awaiting review after the run',
        head: ['Item', 'Reason'],
        rows: reviewQueue(report, reviews).map((q) => [`${q.target} ${q.id}: ${q.title}`, q.reason]),
        empty: 'Nothing is waiting.',
      },
      ...(report.findingLedger
        ? [
            {
              title: 'Recorded by the exploration, not a problem report',
              head: ['Finding', 'Class', 'What was seen'],
              rows: report.findingLedger.filter((e) => e.destination === 'check-result' || e.destination === 'listed-only').map((e) => [`${e.findingId}: ${e.title}`, e.classification, e.actual]),
              empty: 'None.',
            },
          ]
        : []),
      {
        title: 'Regression test candidates',
        head: ['Candidate', 'Requirement', 'Priority', 'Approval', 'Automation', 'Expected'],
        rows: reviewedCandidates(report, reviews).map((c) => [c.id, c.requirementId, c.priority, c.approval, c.checkId ?? 'manual', c.expected]),
        empty: 'None.',
      },
    ],
  };
}

function defectFacts(d: ReturnType<typeof reviewedDefects>[number]): Array<[string, string]> {
  return [
    ['Status', `${d.status}${d.awaitingReview ? ' · awaiting review' : ''}${d.review ? ` · reviewed: ${d.review.action}${d.review.note ? ` (${d.review.note})` : ''}` : ''}`],
    ['Discovered independently by', d.discovery],
    ['Severity / priority / confidence', `${d.severity} / ${d.priority} / ${d.confidence}`],
    ['Requirement', d.requirementId ?? 'none'],
    ['Test account', `${d.account.alias} — ${d.account.role}`],
    ['Original execution', d.originalExecutionId],
    ['Verification execution', d.verificationExecutionId ?? 'none'],
    ['Investigations', d.investigationIds.join(', ') || 'none'],
    ['Affected items', d.items.join(', ') || 'n/a'],
  ];
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function hybridToMarkdown(report: HybridReport, reviews: Review[] = []): string {
  const view = tables(report, reviews);
  const incomplete = report.notices.filter((n) => n.startsWith('REPORT INCOMPLETE'));
  const out = [
    ...(incomplete.length ? [...incomplete.map((n) => `> **${n}**`), ''] : []),
    `# Hybrid verification report — ${report.label ?? report.id}`,
    '',
    ...view.facts.filter((f) => !f.startsWith('REPORT INCOMPLETE')).map((f) => `- ${f}`),
    '',
  ];
  for (const t of view.tables) {
    out.push(`## ${t.title}`, '');
    if (t.rows.length === 0) out.push(t.empty, '');
    else out.push(`| ${t.head.join(' | ')} |`, `|${t.head.map(() => '---').join('|')}|`, ...t.rows.map((r) => `| ${r.map(cell).join(' | ')} |`), '');
  }
  for (const [kind, heading] of SECTIONS) {
    const mine = reviewedDefects(report, reviews).filter((d) => (d.kind ?? 'defect') === kind);
    if (kind !== 'defect' && mine.length === 0) continue;
    out.push(`## ${heading}`, '');
    if (mine.length === 0) out.push('No findings.', '');
    for (const d of mine) out.push(...defectMarkdown(d));
  }
  return out.join('\n');
}

function defectMarkdown(d: ReturnType<typeof reviewedDefects>[number]): string[] {
  const out: string[] = [];
    out.push(`### ${d.id} — ${d.title}`, '', '| Field | Value |', '|---|---|', ...defectFacts(d).map(([k, v]) => `| ${k} | ${cell(v)} |`), '');
    if (d.preconditions.length) out.push('**Preconditions**', '', ...d.preconditions.map((p) => `- ${p}`), '');
    if (d.steps.length) out.push('**Steps to reproduce**', '', ...d.steps.map((s, i) => `${i + 1}. ${s}`), '');
    out.push(`**Expected.** ${d.expected}`, '', `**Actual.** ${d.actual}`, '');
    if (d.console.length || d.network.length) out.push('```text', ...d.console, ...d.network, '```', '');
    for (const e of d.evidence) out.push(`![${cell(e.caption).replace(/[[\]]/g, '')}](${e.store === 'runs' ? '../../runs/' : '../../hybrid/'}${e.executionId}/screenshots/${e.file})`, '');
  return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Self-contained; `screenshots` maps "<executionId>/<file>" to data URIs. */
export function hybridToHtml(report: HybridReport, reviews: Review[] = [], screenshots: Record<string, string> = {}): string {
  const view = tables(report, reviews);
  const table = (t: Table) =>
    `<h2>${esc(t.title)}</h2>${
      t.rows.length
        ? `<div class="scroll"><table><thead><tr>${t.head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : `<p>${esc(t.empty)}</p>`
    }`;
  const defect = (d: ReturnType<typeof reviewedDefects>[number]) => `<article><h3>${esc(d.id)} — ${esc(d.title)}</h3>
<dl>${defectFacts(d)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
    .join('')}</dl>
${d.preconditions.length ? `<h4>Preconditions</h4><ul>${d.preconditions.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
${d.steps.length ? `<h4>Steps to reproduce</h4><ol>${d.steps.map((p) => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}
<h4>Expected</h4><p>${esc(d.expected)}</p><h4>Actual</h4><p>${esc(d.actual)}</p>
${d.console.length || d.network.length ? `<pre>${esc([...d.console, ...d.network].join('\n'))}</pre>` : ''}
${d.evidence
  .flatMap((e) => {
    const src = screenshots[`${e.executionId}/${e.file}`];
    return src ? [`<figure><img alt="${esc(e.caption)}" src="${src}"><figcaption>${esc(e.caption)}</figcaption></figure>`] : [];
  })
  .join('')}
</article>`;
  const incomplete = report.notices.filter((n) => n.startsWith('REPORT INCOMPLETE'));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hybrid verification report ${esc(report.id)}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#172033}
.incomplete{background:#fde2e1;color:#8a1111;border:1px solid #f5b5b2;border-radius:6px;padding:10px 14px;font-weight:600;margin-bottom:16px}
table{border-collapse:collapse;width:100%;font-size:.86rem}td,th{border:1px solid #d5dae3;padding:6px 8px;text-align:left;vertical-align:top}.scroll{overflow-x:auto}
article{border:1px solid #d5dae3;border-radius:8px;padding:12px 16px;margin:16px 0}dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px}dt{font-weight:600}dd{margin:0}
figure{margin:8px 0}img{max-width:100%;border:1px solid #ccd}pre{background:#f3f5f9;padding:8px;overflow:auto}</style></head>
<body>${incomplete.map((n) => `<div class="incomplete" role="alert">${esc(n)}</div>`).join('')}<h1>Hybrid verification report</h1><ul>${view.facts.filter((f) => !f.startsWith('REPORT INCOMPLETE')).map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
${view.tables.map(table).join('')}
${SECTIONS.map(([kind, heading]) => {
  const mine = reviewedDefects(report, reviews).filter((d) => (d.kind ?? 'defect') === kind);
  return kind === 'defect' || mine.length ? `<h2>${heading}</h2>${mine.map(defect).join('') || '<p>No findings.</p>'}` : '';
}).join('')}
</body></html>`;
}
