import type { DefectReport, ExecutionReport, ExecutiveReport } from './model.ts';

/** Markdown for pasting into a ticket, a wiki or a pull request. Pictures are links to the dashboard that produced the report. */

const cell = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const fence = (text: string, lang = '') => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const tick = '`'.repeat(longest + 1);
  return `${tick}${lang}\n${text}\n${tick}`;
};
const bullets = (items: string[]) => (items.length ? items.map((i) => `- ${i.replace(/\r?\n/g, ' ')}`).join('\n') : 'Not recorded');
const numbered = (items: string[]) => (items.length ? items.map((i, n) => `${n + 1}. ${i.replace(/\r?\n/g, ' ')}`).join('\n') : 'Not recorded');

export function defectMarkdown(d: DefectReport, level = 1): string {
  const h = (n: number) => '#'.repeat(Math.min(6, level + n));
  const out: string[] = [
    `${h(0)} ${d.id} — ${d.title}`,
    '',
    '| Field | Value |',
    '|---|---|',
    `| Severity | ${cell(d.severity.label)} |`,
    `| Business priority | ${cell(d.businessPriority.label)} |`,
    `| Verification status | ${cell(d.state.label)} — ${cell(d.state.reason)} |`,
    `| Independent verification | ${cell(d.verification.label)} |`,
    `| Discovery source | ${cell(d.discovery.label)}${d.discovery.detail ? ` (${cell(d.discovery.detail)})` : ''}${d.discovery.modelConfidence ? `; model confidence ${d.discovery.modelConfidence}, which is not proof` : ''} |`,
    `| Business impact | ${cell(d.businessImpact)} |`,
    `| Requirement | ${d.requirement ? `${cell(d.requirement.id)} — ${cell(d.requirement.text)}` : 'Not recorded'} |`,
    `| Environment | ${cell(d.environment.url)} |`,
    `| Browser / viewport | ${cell(d.environment.browser)} · ${cell(d.environment.viewport)} |`,
    `| Test account | ${cell(d.account)} (alias only) |`,
    `| Execution | ${d.execution.kind} \`${d.execution.id}\` |`,
    `| Reproduced in a fresh session | ${d.verification.reproduced === null ? 'Not recorded' : d.verification.reproduced ? 'Yes' : 'No'} |`,
    '',
    `${h(1)} Preconditions`,
    bullets(d.preconditions),
    '',
    `${h(1)} Steps to reproduce`,
    numbered(d.steps),
    '',
    `${h(1)} Expected result`,
    d.expected,
    '',
    `${h(1)} Actual result`,
    d.actual,
    '',
    `${h(1)} Evidence`,
  ];
  if (!d.evidence.length) out.push('No screenshots were kept for this finding.');
  for (const e of d.evidence) {
    if (e.before && e.after) out.push(`- ${e.before.caption.replace(/^Before: /, '')}: [before](${e.before.url}) · [after](${e.after.url})`);
    else {
      const one = e.single ?? e.before ?? e.after;
      if (one) out.push(`- [${one.caption.replace(/[[\]]/g, '')}](${one.url})`);
    }
  }
  if (d.console.length) out.push('', `${h(2)} Console`, fence(d.console.join('\n')));
  if (d.network.length) out.push('', `${h(2)} Network`, fence(d.network.join('\n')));
  out.push('', `${h(1)} Independent verification`, d.independentVerification.summary);
  if (d.independentVerification.original.length) out.push('', 'The model asserted:', bullets(d.independentVerification.original.map((o) => `${o.assertion} (expected: ${o.expected})`)));
  if (d.independentVerification.checks.length) {
    out.push('', '| Source | Outcome | Assertion | Expected |', '|---|---|---|---|');
    for (const c of d.independentVerification.checks) out.push(`| ${c.source === 'independent' ? 'Independent check' : 'Replay of the model’s own steps'} | ${cell(c.outcome)}${c.reproduced === true ? ' (reproduced)' : ''} | ${cell(c.assertion)} | ${cell(c.expected)} |`);
  } else out.push('', 'No second check exists for this defect.');
  out.push('', `${h(1)} Reproduction script`, d.reproduction.note, '', fence(d.reproduction.script, d.reproduction.language === 'typescript' ? 'ts' : 'text'));
  if (d.review.length) out.push('', `${h(1)} Review history`, bullets(d.review.map((r) => `${r.at} — ${r.action}${r.classification ? ` as ${r.classification}` : ''}${r.duplicateOf ? ` of ${r.duplicateOf}` : ''}${r.note ? `: ${r.note}` : ''}`)));
  if (d.notRecorded.length) out.push('', `> Not recorded for this defect: ${d.notRecorded.join(', ')}.`);
  return out.join('\n');
}

export function executiveMarkdown(e: ExecutiveReport, level = 1): string {
  const h = (n: number) => '#'.repeat(Math.min(6, level + n));
  const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');
  return [
    `${h(0)} Executive summary — ${e.execution.label}`,
    '',
    `${e.execution.kind === 'hybrid' ? 'Hybrid execution' : 'Run'} · ${e.execution.status} · ${e.execution.target} · ${e.execution.startedAt}  `,
    `${e.execution.provider} · ${e.execution.model}`,
    '',
    `**${e.summary.headline}**`,
    '',
    bullets(e.summary.points),
    '',
    `> **This is not a release decision.** ${e.scopeNotice}`,
    '',
    `*${e.basisNote}*`,
    '',
    `${h(1)} Key figures`,
    table(['Measure', 'Value', 'Note'], e.figures.map((f) => [f.label, f.value, f.note ?? ''])),
    '',
    `${h(1)} Agent reliability: ${e.trust.resultLabel}`,
    e.trust.summary,
    '',
    table(['Gate', 'Requirement', 'Measured', 'Result', 'Why'], e.trust.gates.map((g) => [`${g.label}${g.critical ? ' (critical)' : ''}`, g.requirement, g.measured, g.resultLabel, g.detail])),
    '',
    `${h(1)} Findings`,
    `By severity (weights: ${e.weights}):`,
    '',
    table(['Severity', 'Findings'], e.severity.map((s) => [s.label, String(s.count)])),
    '',
    table(['Lifecycle state', 'Findings'], e.lifecycle.map((s) => [s.label, String(s.count)])),
    ...(e.attention.length ? ['', `${h(2)} Critical and high findings to read first`, table(['Id', 'Finding', 'Severity', 'State', 'Requirement'], e.attention.map((a) => [a.id, a.title, a.severity, a.state, a.requirement]))] : []),
    '',
    `${h(1)} Coverage`,
    `Critical workflows covered: ${e.coverage.criticalCovered}.`,
    '',
    table(['Status', 'All requirements', 'Critical'], e.coverage.byStatus.map((s, i) => [s.label, String(s.count), String(e.coverage.critical[i]?.count ?? 0)])),
    ...(e.gaps.length ? ['', `${h(2)} Where to look first`, table(['Requirement', 'Status', 'Why it ranks here', 'Priority'], e.gaps.map((g) => [`${g.id} ${g.text}`, g.status, g.reason, String(g.priority)]))] : []),
    '',
    `${h(1)} Cost and time`,
    table(['Measure', 'Value'], [['Cost', e.cost.total], ['Cost per accepted defect', e.cost.perAcceptedDefect], ['Duration', e.cost.duration], ['Tokens', e.cost.tokens]]),
    ...(e.summary.caveats.length ? ['', `${h(1)} What these figures cannot tell you`, bullets(e.summary.caveats)] : []),
    '',
    `_Generated ${e.generatedAt}. Figures not recorded are shown as Unavailable._`,
  ].join('\n');
}

export function executionMarkdown(r: ExecutionReport): string {
  const parts = [executiveMarkdown(r.executive, 1), '', `# Defects (${r.defects.length})`, ''];
  if (!r.defects.length) parts.push('No defects recorded.');
  for (const d of r.defects) parts.push(defectMarkdown(d, 2), '', '---', '');
  if (r.setAside.length) {
    parts.push('# Set aside', '', '| Id | Finding | State | Why |', '|---|---|---|---|');
    for (const s of r.setAside) parts.push(`| ${cell(s.id)} | ${cell(s.title)} | ${cell(s.state)} | ${cell(s.reason)} |`);
  }
  return parts.join('\n');
}
