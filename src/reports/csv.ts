import { LIFECYCLE_LABEL } from '../quality/lifecycle.ts';
import { SEVERITY_LABEL } from '../quality/severity.ts';
import type { DefectReport } from './model.ts';

/**
 * Jira-compatible CSV (Jira Cloud and Server "Import issues from CSV").
 * - Priority uses Jira's default scheme; severity, state and discovery go in labels and the description, because Jira has no standard field for them.
 * - `Labels` is repeated, one value per column, as Jira expects.
 * - Every cell that a spreadsheet would read as a formula is neutralised.
 */

const PRIORITY: Record<string, string> = { P1: 'Highest', P2: 'High', P3: 'Medium', P4: 'Low' };
const MAX_LABELS = 6;

/** Cells starting with = + - @ tab CR or LF (even after leading spaces) are executed as formulas by spreadsheets; a leading apostrophe shows them as text. */
export function safeCell(value: unknown): string {
  const s = String(value ?? '');
  return /^[\t\r\n]|^\s*[=+\-@]/.test(s) ? `'${s}` : s;
}

function quote(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const label = (s: string) => s.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');

function description(d: DefectReport): string {
  const lines: string[] = [
    `*Severity:* ${d.severity.label}   *Business priority:* ${d.businessPriority.label}`,
    `*Verification status:* ${d.state.label} — ${d.state.reason}`,
    `*Discovery source:* ${d.discovery.label}${d.discovery.modelConfidence ? ` (model confidence ${d.discovery.modelConfidence}; not proof)` : ''}`,
    `*Business impact:* ${d.businessImpact}`,
    d.requirement ? `*Requirement:* ${d.requirement.id} — ${d.requirement.text}` : '*Requirement:* Not recorded',
    `*Environment:* ${d.environment.url}; ${d.environment.browser}; ${d.environment.viewport}`,
    `*Test account:* ${d.account} (alias only)`,
    '',
    ...(d.preconditions.length ? ['*Preconditions*', ...d.preconditions.map((p) => `* ${p}`), ''] : []),
    '*Steps to reproduce*',
    ...(d.steps.length ? d.steps.map((s) => `# ${s}`) : ['Not recorded']),
    '',
    `*Expected:* ${d.expected}`,
    `*Actual:* ${d.actual}`,
    '',
    `*Independent verification:* ${d.independentVerification.summary}`,
    `*Execution:* ${d.execution.kind} ${d.execution.id} (${d.execution.label})`,
    `*Defect id:* ${d.id}`,
  ];
  if (d.evidence.length) lines.push('', `*Evidence:* ${d.evidence.length} screenshot set${d.evidence.length === 1 ? '' : 's'} in the execution report; attach them from the dashboard export.`);
  return lines.join('\n');
}

export function jiraCsv(defects: DefectReport[]): string {
  const labelCols = Array.from({ length: MAX_LABELS }, () => 'Labels');
  const header = ['Summary', 'Issue Type', 'Priority', 'Description', 'Environment', ...labelCols, 'Defect ID', 'Severity', 'Verification status', 'Discovery source', 'Requirement', 'Execution ID'];
  const rows = defects.map((d) => {
    const labels = [`severity-${label(d.severity.label)}`, `status-${label(d.state.id)}`, `discovery-${label(d.discovery.id)}`, d.requirement ? `req-${label(d.requirement.id)}` : '', 'ai-exploratory-qa'].filter(Boolean);
    const cols = [
      `${d.id}: ${d.title}`.slice(0, 250),
      d.kind === 'defect' ? 'Bug' : 'Task',
      d.businessPriority.code ? (PRIORITY[d.businessPriority.code] ?? 'Medium') : 'Medium',
      description(d),
      `${d.environment.url}; ${d.environment.browser}; ${d.environment.viewport}`,
      ...Array.from({ length: MAX_LABELS }, (_, i) => labels[i] ?? ''),
      d.id,
      d.severity.level ? SEVERITY_LABEL[d.severity.level] : 'Not recorded',
      LIFECYCLE_LABEL[d.state.id],
      d.discovery.label,
      d.requirement?.id ?? '',
      d.execution.id,
    ];
    return cols.map((c) => quote(safeCell(c))).join(',');
  });
  return [header.join(','), ...rows].join('\r\n') + '\r\n';
}
