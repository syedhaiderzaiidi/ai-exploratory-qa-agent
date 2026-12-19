import type { ExecutionAssessment } from '../quality/assess.ts';
import { COVERAGE_LABEL, type CoverageName } from '../quality/coverage.ts';
import { GATE_RESULT_LABEL, type Gate, type GateResult } from '../quality/gates.ts';
import { DISCOVERY_LABEL, LIFECYCLE_LABEL, VERIFICATION_LABEL, type LifecycleState } from '../quality/lifecycle.ts';
import { evidenceUrl, type DefectRecord, type EvidenceFile } from '../quality/records.ts';
import { percent } from '../quality/ratio.ts';
import { RISK_SEVERITIES, SEVERITY_LABEL, type RiskSeverity } from '../quality/severity.ts';
import { executiveSummary, type ExecutiveSummary } from '../quality/summary.ts';
import { reproductionScript, type ReproductionScript } from './script.ts';

/**
 * What a report says, built only from stored facts. Renderers (HTML, Markdown,
 * PDF, CSV) never add a figure; a field that was not recorded reads
 * "Not recorded", never a guess. Exports are redacted after this model is built.
 */

export const NOT_RECORDED = 'Not recorded';
export const REPORT_SCHEMA_VERSION = 1;

export interface ImageRef {
  caption: string;
  file: EvidenceFile;
  /** Where the dashboard serves the picture. */
  url: string;
}

export interface EvidenceView {
  caption: string;
  before?: ImageRef;
  after?: ImageRef;
  single?: ImageRef;
}

export interface VerificationCheck {
  /** `independent` was built from the requirement; `replay` re-ran the model's own steps. */
  source: 'independent' | 'replay';
  outcome: string;
  reproduced: boolean | null;
  assertion: string;
  expected: string;
  weaknesses: string[];
}

export interface DefectReport {
  schemaVersion: 1;
  type: 'defect-report';
  generatedAt: string;
  id: string;
  key: string;
  title: string;
  kind: DefectRecord['kind'];
  severity: { level: RiskSeverity | null; label: string; stored: string | null };
  businessPriority: { code: string | null; label: string };
  state: { id: LifecycleState; label: string; reason: string };
  verification: { id: string; label: string; reason: string; reproduced: boolean | null; reproducibleEvidence: boolean | null };
  discovery: { id: string; label: string; detail: string | null; modelConfidence: string | null };
  businessImpact: string;
  environment: { url: string; browser: string; viewport: string };
  account: string;
  preconditions: string[];
  steps: string[];
  expected: string;
  actual: string;
  evidence: EvidenceView[];
  console: string[];
  network: string[];
  independentVerification: { summary: string; original: Array<{ assertion: string; expected: string }>; checks: VerificationCheck[] };
  requirement: { id: string; text: string } | null;
  reproduction: ReproductionScript;
  execution: { kind: 'run' | 'hybrid'; id: string; label: string; startedAt: string; target: string };
  occurrences: number;
  review: Array<{ at: string; action: string; classification: string | null; note: string | null; duplicateOf: string | null }>;
  /** Names of fields this execution did not record. */
  notRecorded: string[];
}

const img = (caption: string, file: EvidenceFile | undefined): ImageRef | undefined => (file ? { caption, file, url: evidenceUrl(file) } : undefined);

const PRIORITY_LABEL: Record<string, string> = {
  P1: 'P1 — highest: a critical outcome is wrong',
  P2: 'P2 — high',
  P3: 'P3 — normal',
  P4: 'P4 — low',
};

export interface BuildContext {
  generatedAt?: string;
  /** Requirement text by id, from the execution's coverage rows. */
  requirementText?: (id: string) => string | undefined;
}

export function buildDefectReport(r: DefectRecord, ctx: BuildContext = {}): DefectReport {
  const missing: string[] = [];
  const text = (v: string | undefined | null, name: string): string => {
    if (v && v.trim()) return v;
    missing.push(name);
    return NOT_RECORDED;
  };
  const requirementText = r.requirementId ? ctx.requirementText?.(r.requirementId) : undefined;
  const verifiers = r.verificationDetail.verifiers;
  const independent = verifiers.filter((v) => v.independentSource);
  const summary =
    verifiers.length === 0 || r.verification === 'independently-verified'
      ? r.verificationReason
      : independent.length
        ? `${independent.filter((v) => v.outcome === 'fail').length} of ${independent.length} independent check${independent.length === 1 ? '' : 's'} failed. ${r.verificationReason}`
        : `Only a replay of the model’s own steps exists. ${r.verificationReason}`;

  const environment = { url: text(r.environment.url, 'environment'), browser: text(r.environment.browser, 'browser'), viewport: text(r.environment.viewport, 'viewport') };
  const account = r.account ? `${r.account.alias}${r.account.role ? ` (${r.account.role})` : ''}` : text(undefined, 'account');
  const businessImpact = text(r.businessImpact, 'businessImpact');
  if (!r.steps.length) missing.push('steps');
  if (!r.evidence.length) missing.push('screenshots');

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    type: 'defect-report',
    generatedAt: ctx.generatedAt ?? new Date().toISOString(),
    id: r.id,
    key: r.key,
    title: r.title,
    kind: r.kind,
    severity: { level: r.severity ?? null, label: r.severity ? SEVERITY_LABEL[r.severity] : NOT_RECORDED, stored: r.severityStored ?? null },
    businessPriority: { code: r.priority ?? null, label: r.priority ? (PRIORITY_LABEL[r.priority] ?? r.priority) : NOT_RECORDED },
    state: { id: r.state, label: LIFECYCLE_LABEL[r.state], reason: r.stateReason },
    verification: { id: r.verification, label: VERIFICATION_LABEL[r.verification], reason: r.verificationReason, reproduced: r.reproduced, reproducibleEvidence: r.reproducibleEvidence },
    discovery: { id: r.discovery, label: DISCOVERY_LABEL[r.discovery], detail: r.discoveryDetail ?? null, modelConfidence: r.confidence ?? null },
    businessImpact,
    environment,
    account,
    preconditions: r.preconditions,
    steps: r.steps,
    expected: text(r.expected, 'expected'),
    actual: text(r.actual, 'actual'),
    evidence: r.evidence.map((e) => ({ caption: e.caption, before: img(`Before: ${e.caption}`, e.before), after: img(`After: ${e.caption}`, e.after), single: img(e.caption, e.single) })),
    console: r.console,
    network: r.network,
    independentVerification: {
      summary,
      original: r.verificationDetail.original,
      checks: verifiers.map((v) => ({ source: v.independentSource ? 'independent' : 'replay', outcome: v.outcome, reproduced: v.reproduced, assertion: v.assertion, expected: v.expected, weaknesses: v.weaknesses })),
    },
    requirement: r.requirementId ? { id: r.requirementId, text: requirementText ?? NOT_RECORDED } : null,
    reproduction: reproductionScript(r, ctx.requirementText),
    execution: { kind: r.execution.kind, id: r.execution.id, label: r.execution.label ?? NOT_RECORDED, startedAt: r.execution.startedAt, target: r.execution.targetUrl },
    occurrences: r.occurrences,
    review: r.decisions.map((d) => ({ at: d.at, action: d.action, classification: d.classification ?? null, note: d.note ?? null, duplicateOf: d.duplicateOf ?? null })),
    notRecorded: missing,
  };
}

/* ---------- execution and executive reports ---------- */

export interface GateRow {
  id: string;
  label: string;
  critical: boolean;
  requirement: string;
  measured: string;
  result: GateResult;
  resultLabel: string;
  detail: string;
}

const gateRow = (g: Gate): GateRow => ({
  id: g.id,
  label: g.label,
  critical: g.critical,
  requirement: g.requirement,
  measured: g.measured === null ? 'Unavailable' : g.id === 'critical-incorrect-passes' || g.id === 'evidence-reproducible' ? String(g.measured) : percent(g.measured),
  result: g.result,
  resultLabel: GATE_RESULT_LABEL[g.result],
  detail: g.detail,
});

export interface Figure {
  label: string;
  value: string;
  note?: string;
}

export interface ExecutiveReport {
  schemaVersion: 1;
  type: 'executive-summary';
  generatedAt: string;
  execution: { key: string; id: string; label: string; kind: 'run' | 'hybrid'; startedAt: string; target: string; status: string; provider: string; model: string };
  basis: 'benchmark' | 'live';
  basisNote: string;
  scopeNotice: string;
  trust: { result: GateResult; resultLabel: string; summary: string; failedCritical: string[]; gates: GateRow[] };
  summary: ExecutiveSummary;
  figures: Figure[];
  severity: Array<{ label: string; count: number }>;
  lifecycle: Array<{ label: string; count: number }>;
  coverage: { byStatus: Array<{ label: string; count: number }>; critical: Array<{ label: string; count: number }>; criticalCovered: string };
  attention: Array<{ id: string; title: string; severity: string; state: string; requirement: string }>;
  gaps: Array<{ id: string; text: string; status: string; reason: string; priority: number }>;
  cost: { total: string; perAcceptedDefect: string; duration: string; tokens: string };
  weights: string;
}

const usd = (v: number | null) => (v === null ? 'Unavailable' : v === 0 ? '$0.00' : v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(3)}`);
const dur = (ms: number | null) => {
  if (ms === null) return 'Unavailable';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 90) return `${s.toFixed(0)} s`;
  const m = Math.floor(s / 60);
  return m < 90 ? `${m} min ${Math.round(s % 60)} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const num = (v: number | null) => (v === null ? 'Unavailable' : v.toLocaleString('en-GB'));

export function buildExecutiveReport(a: ExecutionAssessment, scopeNotice: string, generatedAt = new Date().toISOString()): ExecutiveReport {
  const s = a.summary;
  const l = a.live;
  const b = a.benchmark;
  const cov = a.coverage;
  const figures: Figure[] = [];
  if (b) {
    figures.push({ label: 'Risk-weighted detection', value: percent(b.detection.riskWeighted.value), note: `${b.detection.riskWeighted.earned} of ${b.detection.riskWeighted.possible} severity points` });
    figures.push({ label: 'Weighted precision', value: percent(b.precision.weighted.value), note: `unweighted ${percent(b.precision.overall)}` });
    const judged = b.precision.overall.denominator > 0;
    figures.push({ label: 'False positives / missed seeded defects', value: judged ? `${b.falsePositives} / ${b.falseNegatives}` : `Unavailable / ${b.falseNegatives}`, note: judged ? undefined : 'findings were not judged against the known defects' });
    figures.push({ label: 'Incorrect passes on known workflows', value: b.incorrectPass.judged > 0 ? `${b.incorrectPass.incorrect} of ${b.incorrectPass.judged}` : 'Unavailable', note: b.incorrectPass.judged > 0 ? undefined : 'no pass was judged against a known state' }); 
  } else {
    figures.push({ label: 'Risk-weighted findings', value: String(l.accepted.riskWeightedFindings), note: 'accepted defects weighted by severity; what was found, not what exists' });
    figures.push({ label: 'Reviewer acceptance', value: percent(l.reviewerAcceptance), note: `${l.reviewerAcceptance.numerator} of ${l.reviewerAcceptance.denominator} reviewed` });
  }
  figures.push({ label: 'Critical workflow coverage', value: percent(cov.critical.covered), note: `${cov.critical.covered.numerator} of ${cov.critical.covered.denominator} critical requirements` });
  figures.push({ label: 'Accepted defects', value: String(l.accepted.defects), note: `${l.accepted.humanAccepted} accepted by a person, ${l.accepted.verified} reproduced and verified` });
  figures.push({ label: 'Awaiting human review', value: String(l.findings.byState['awaiting-review']) });
  figures.push({ label: 'Distinct findings / duplicates', value: `${l.findings.unique} / ${l.findings.duplicates}` });

  const standing = a.records.filter((r) => r.state !== 'rejected' && r.state !== 'duplicate');
  const rank = (x: DefectRecord) => RISK_SEVERITIES.indexOf(x.severity ?? 'low');
  const attention = standing
    .filter((r) => r.severity === 'critical' || r.severity === 'high')
    .sort((x, y) => rank(x) - rank(y))
    .slice(0, 10)
    .map((r) => ({ id: r.id, title: r.title, severity: r.severity ? SEVERITY_LABEL[r.severity] : NOT_RECORDED, state: LIFECYCLE_LABEL[r.state], requirement: r.requirementId ?? NOT_RECORDED }));

  const statuses = Object.keys(COVERAGE_LABEL) as CoverageName[];
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    type: 'executive-summary',
    generatedAt,
    execution: { key: s.key, id: s.id, label: s.label ?? `${s.kind === 'hybrid' ? 'Hybrid' : 'Run'} ${s.id.slice(0, 8)}`, kind: s.kind, startedAt: s.startedAt, target: s.targetUrl, status: s.status, provider: s.provider.label, model: s.provider.model ?? NOT_RECORDED },
    basis: a.basis,
    basisNote: a.basis === 'benchmark' ? `Measured against a known defect list${a.evaluation ? `: ${a.evaluation.title}` : ''}.` : l.basis,
    scopeNotice,
    trust: { result: a.trust.result, resultLabel: GATE_RESULT_LABEL[a.trust.result], summary: a.trust.summary, failedCritical: a.trust.failedCritical, gates: a.trust.gates.map(gateRow) },
    summary: executiveSummary(a),
    figures,
    severity: [...RISK_SEVERITIES.map((k) => ({ label: SEVERITY_LABEL[k], count: l.findings.bySeverity[k] })), { label: 'Severity not recorded', count: l.findings.bySeverity.unrated }],
    lifecycle: (Object.keys(LIFECYCLE_LABEL) as LifecycleState[]).map((k) => ({ label: LIFECYCLE_LABEL[k], count: l.findings.byState[k] })),
    coverage: {
      byStatus: statuses.map((k) => ({ label: COVERAGE_LABEL[k], count: cov.byStatus[k] })),
      critical: statuses.map((k) => ({ label: COVERAGE_LABEL[k], count: cov.critical.byStatus[k] })),
      criticalCovered: percent(cov.critical.covered),
    },
    attention,
    gaps: cov.priorities.slice(0, 8).map((p) => ({ id: p.id, text: p.text, status: COVERAGE_LABEL[p.status], reason: p.priorityReason, priority: p.priority })),
    cost: { total: usd(s.usage.costUsd), perAcceptedDefect: usd(l.costPerAcceptedDefectUsd), duration: dur(s.durationMs), tokens: `${num(s.usage.inputTokens)} in / ${num(s.usage.outputTokens)} out` },
    weights: RISK_SEVERITIES.map((k) => `${SEVERITY_LABEL[k]} ${a.config.weights[k]}`).join(', '),
  };
}

export interface ExecutionReport {
  schemaVersion: 1;
  type: 'execution-report';
  generatedAt: string;
  executive: ExecutiveReport;
  defects: DefectReport[];
  /** Rejected and duplicate records: listed so nothing disappears, not described in full. */
  setAside: Array<{ id: string; title: string; state: string; reason: string }>;
}

export function buildExecutionReport(a: ExecutionAssessment, scopeNotice: string, generatedAt = new Date().toISOString()): ExecutionReport {
  const reqText = requirementLookup(a);
  const standing = a.records.filter((r) => r.state !== 'rejected' && r.state !== 'duplicate');
  const aside = a.records.filter((r) => r.state === 'rejected' || r.state === 'duplicate');
  const order = (r: DefectRecord) => RISK_SEVERITIES.indexOf(r.severity ?? 'low') + (r.severity ? 0 : 0.5);
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    type: 'execution-report',
    generatedAt,
    executive: buildExecutiveReport(a, scopeNotice, generatedAt),
    defects: [...standing].sort((x, y) => order(x) - order(y) || x.id.localeCompare(y.id)).map((r) => buildDefectReport(r, { generatedAt, requirementText: reqText })),
    setAside: aside.map((r) => ({ id: r.id, title: r.title, state: LIFECYCLE_LABEL[r.state], reason: r.stateReason })),
  };
}

export const requirementLookup = (a: ExecutionAssessment) => {
  const map = new Map(a.coverage.rows.map((r) => [r.id, r.text]));
  return (id: string) => map.get(id);
};
