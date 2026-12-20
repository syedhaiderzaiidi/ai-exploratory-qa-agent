import type { Defect, EvidenceRef, HybridReport, TestResult } from '../shared/hybrid.ts';
import type { Account, Finding, RunReport } from '../shared/schemas.ts';
import { assessVerification, deriveState, type Decision, type Discovery, type LifecycleState, type VerificationStatus, type VerifierResult } from './lifecycle.ts';
import { toRiskSeverity, type RiskSeverity } from './severity.ts';

/**
 * One shape for a defect, whichever kind of execution produced it. Built from
 * stored reports at read time: nothing here is written back, so reports saved
 * by earlier versions keep working and keep their original evidence.
 */

export interface EvidenceFile {
  store: 'runs' | 'hybrid';
  executionId: string;
  file: string;
}

export interface EvidenceItem {
  caption: string;
  before?: EvidenceFile;
  after?: EvidenceFile;
  single?: EvidenceFile;
}

export interface ExecutionRef {
  kind: 'run' | 'hybrid';
  id: string;
  label?: string;
  targetUrl: string;
  startedAt: string;
}

export type FindingKindName = 'defect' | 'accessibility' | 'usability';

export interface DefectRecord {
  /** Unique across executions: `<kind>:<execution id>:<id>`. */
  key: string;
  id: string;
  title: string;
  kind: FindingKindName;
  severity?: RiskSeverity;
  /** Severity exactly as stored. */
  severityStored?: string;
  priority?: 'P1' | 'P2' | 'P3' | 'P4';
  state: LifecycleState;
  stateReason: string;
  discovery: Discovery;
  /** How the discoverer found it, where recorded (`ai-check`, `invariant`, …). */
  discoveryDetail?: string;
  verification: VerificationStatus;
  verificationReason: string;
  /** Failed again in a fresh session. */
  reproduced: boolean | null;
  requirementId?: string;
  execution: ExecutionRef;
  businessImpact?: string;
  preconditions: string[];
  steps: string[];
  expected: string;
  actual: string;
  account?: Account;
  environment: { url: string; browser?: string; viewport?: string };
  evidence: EvidenceItem[];
  console: string[];
  network: string[];
  /** Records that describe the same failure share a group. */
  duplicateGroup: string;
  /** Times the same failure was merged into this record. */
  occurrences: number;
  confidence?: 'high' | 'medium' | 'low';
  decisions: Decision[];
  foundAt?: string;
  /** Deterministic check or regression test that can run it again. */
  checkId?: string;
  /** Optional application adapter id when a target-specific adapter was used. */
  adapterId?: string;
  /** The evidence a person needs to repeat it: steps and at least one picture, and it reproduced. */
  reproducibleEvidence: boolean | null;
  /** What the model asserted, and every check that was run to judge it. Empty where no second check exists. */
  verificationDetail: { original: Array<{ assertion: string; expected: string }>; verifiers: VerifierResult[] };
}

export function evidenceUrl(f: EvidenceFile): string {
  return `/api/${f.store}/${f.executionId}/screenshots/${f.file}`;
}

const DECIDING = (d: Decision) => d;

/** Steps, a picture and a fresh-session reproduction: what someone needs to repeat and believe it. */
export function hasReproducibleEvidence(r: Pick<DefectRecord, 'reproduced' | 'steps' | 'evidence'>): boolean | null {
  if (r.reproduced === null) return null;
  return r.reproduced === true && r.steps.length > 0 && r.evidence.length > 0;
}

/* ---------- runs ---------- */

const KIND: Partial<Record<Finding['classification'], FindingKindName>> = {
  'confirmed-defect': 'defect',
  'suspected-defect': 'defect',
  'accessibility-violation': 'accessibility',
  'usability-concern': 'usability',
};

const DETERMINISTIC_SOURCES: Array<NonNullable<Finding['discoverySource']>> = ['invariant', 'audit', 'sweep'];

function runDiscovery(report: RunReport, f: Finding): Discovery {
  if (!report.provider.live) return 'deterministic';
  if (f.discoverySource && DETERMINISTIC_SOURCES.includes(f.discoverySource)) return 'deterministic';
  return 'ai';
}

function runEvidence(report: RunReport, f: Finding): EvidenceItem[] {
  const file = (name: string): EvidenceFile => ({ store: 'runs', executionId: report.id, file: name });
  const items: EvidenceItem[] = (f.evidence ?? []).filter((e) => e.before || e.after).map((e) => ({ caption: `Step ${e.step}: ${e.caption}`, before: e.before ? file(e.before) : undefined, after: e.after ? file(e.after) : undefined }));
  if (f.screenshot) items.push({ caption: 'Screenshot at the point of failure', single: file(f.screenshot) });
  return items;
}

/** Findings of an ordinary run. Observations, blocked tests and the like are not defects and are left out. */
export function recordsFromRun(report: RunReport, decisions: Record<string, Decision[]> = {}): DefectRecord[] {
  const exec: ExecutionRef = { kind: 'run', id: report.id, label: report.label, targetUrl: report.config.targetUrl, startedAt: report.startedAt };
  const out: DefectRecord[] = [];
  for (const f of report.findings) {
    const kind = KIND[f.classification];
    const inconclusive = f.classification === 'inconclusive';
    if (!kind && !inconclusive) continue;
    const discovery = runDiscovery(report, f);
    // A rule that reproduces needs no model's word; a model's own check replayed is still only the model's check.
    const verification: VerificationStatus = f.verificationStatus === 'reproduced' ? 'reproduced' : f.verificationStatus === 'not-reproduced' ? 'not-reproduced' : 'unverified';
    const strongEnough = f.evidenceQuality !== 'weak';
    const decided = decisions[f.id] ?? [];
    const derived = deriveState({
      discovery,
      verification: verification === 'reproduced' && !strongEnough && discovery === 'deterministic' ? 'unverified' : verification,
      reproduced: f.verificationStatus === 'reproduced' ? true : f.verificationStatus === 'not-reproduced' ? false : null,
      awaitingReview: f.classification === 'usability-concern',
      reviewReason: f.classification === 'usability-concern' ? 'Advisory finding: a person decides whether it matters.' : undefined,
      inconclusive,
      inconclusiveReason: inconclusive ? f.actualResult : undefined,
      decisions: decided,
    });
    const viewport = `${f.viewport.width}×${f.viewport.height}`;
    const record: DefectRecord = {
      key: `run:${report.id}:${f.id}`,
      id: f.id,
      title: f.title,
      kind: kind ?? 'defect',
      severity: toRiskSeverity(f.severity),
      severityStored: f.severity,
      priority: f.priority,
      state: derived.state,
      stateReason: derived.reason,
      discovery,
      discoveryDetail: f.discoverySource,
      verification,
      verificationReason: verification === 'reproduced' ? 'Replayed in a fresh browser session; the replay uses the same check, so it is not an independent verification.' : verification === 'not-reproduced' ? 'The replay did not fail again.' : 'Replay was not attempted.',
      reproduced: f.verificationStatus === 'reproduced' ? true : f.verificationStatus === 'not-reproduced' ? false : null,
      requirementId: f.requirementId,
      execution: exec,
      businessImpact: f.businessImpact,
      preconditions: f.preconditions,
      steps: f.reproductionSteps,
      expected: f.expectedResult,
      actual: f.actualResult,
      account: f.account ?? report.account,
      environment: { url: f.applicationUrl, browser: f.browser, viewport },
      evidence: runEvidence(report, f),
      console: f.consoleErrors,
      network: f.networkErrors,
      duplicateGroup: `run:${report.id}:${f.signature ?? f.id}`,
      occurrences: f.occurrences ?? 1,
      confidence: f.confidence,
      decisions: decided.map(DECIDING),
      foundAt: f.timestamp,
      reproducibleEvidence: null,
      verificationDetail: { original: [], verifiers: [] },
    };
    record.reproducibleEvidence = hasReproducibleEvidence(record);
    out.push(record);
  }
  return out;
}

/* ---------- hybrid executions ---------- */

function pairEvidence(refs: EvidenceRef[]): EvidenceItem[] {
  const file = (r: EvidenceRef): EvidenceFile => ({ store: r.store, executionId: r.executionId, file: r.file });
  const items: EvidenceItem[] = [];
  for (let i = 0; i < refs.length; i++) {
    const r = refs[i]!;
    const next = refs[i + 1];
    if (/^before:/i.test(r.caption) && next && /^after:/i.test(next.caption)) {
      items.push({ caption: r.caption.replace(/^before:\s*/i, ''), before: file(r), after: file(next) });
      i += 1;
    } else items.push({ caption: r.caption, single: file(r) });
  }
  return items;
}

const toVerifier = (r: TestResult, independent: boolean): VerifierResult => ({
  outcome: r.outcome,
  reproduced: r.reproduced,
  assertion: r.assertion,
  expected: r.expected,
  weaknesses: r.weaknesses,
  independentSource: independent,
});

export interface HybridContext {
  /** Browser name by source execution id, where a source run recorded it. */
  browserOf?: (executionId: string) => string | undefined;
}

export function recordsFromHybrid(report: HybridReport, decisions: Record<string, Decision[]> = {}, ctx: HybridContext = {}): DefectRecord[] {
  const exec: ExecutionRef = { kind: 'hybrid', id: report.id, label: report.label, targetUrl: report.targetUrl, startedAt: report.createdAt };
  const independentIds = new Set(report.sources.filter((s) => s.role !== 'replay' && s.independent).map((s) => s.executionId));
  // Phase 2 Playwright verification runs under the hybrid execution's own id; earlier saved reports did not add a source entry for it.
  independentIds.add(report.id);
  const hasSources = report.sources.length > 0;
  const all = [...report.results.ai, ...report.results.deterministic, ...report.results.assisted];
  const out: DefectRecord[] = [];

  for (const d of report.defects) {
    const mine = all.filter((r) => d.resultIds.includes(r.id));
    const original = mine.filter((r) => r.source === 'ai');
    const verifiers = mine.filter((r) => r.source === 'deterministic').map((r) => toVerifier(r, hasSources ? independentIds.has(r.executionId) : true));
    const investigation = report.investigations.filter((i) => d.investigationIds.includes(i.id) && i.resolution === 'confirmed' && i.deterministicRerun === 'fail');

    let verification = assessVerification(original, verifiers);
    // A confirmed re-run by the independent check during an investigation counts, even when no standing result carries it.
    if (verification.status !== 'independently-verified' && investigation.length && d.discovery !== 'ai')
      verification = { status: 'independently-verified', reason: 'The independent check failed again when the discrepancy was investigated.' };
    if (verification.status === 'unverified' && d.status === 'confirmed' && d.discovery === 'ai')
      verification = { status: 'reproduced', reason: 'Reproduced by replaying the model’s own steps; no independent check has judged it.' };

    const status = d.status;
    const decided = decisions[d.id] ?? [];
    const derived = deriveState({
      discovery: d.discovery,
      verification: verification.status,
      reproduced: mine.some((r) => r.reproduced === true) ? true : mine.some((r) => r.reproduced === false) ? false : d.status === 'confirmed' ? true : null,
      awaitingReview: d.awaitingReview,
      reviewReason: d.reviewReason,
      inconclusive: status === 'intermittent' || status === 'automation-failure',
      inconclusiveReason: status === 'intermittent' ? 'The failure did not repeat every time.' : status === 'automation-failure' ? 'The automation failed; the application may be fine.' : undefined,
      decisions: decided,
    });

    const first = mine.map((r) => r.at).sort()[0];
    const record: DefectRecord = {
      key: `hybrid:${report.id}:${d.id}`,
      id: d.id,
      title: d.title,
      kind: d.kind ?? 'defect',
      severity: toRiskSeverity(d.severity),
      severityStored: d.severity,
      priority: d.priority,
      state: derived.state,
      stateReason: derived.reason,
      discovery: d.discovery,
      verification: verification.status,
      verificationReason: verification.reason,
      reproduced: mine.length ? (mine.some((r) => r.reproduced === true) ? true : mine.some((r) => r.reproduced === false) ? false : null) : d.status === 'confirmed' ? true : null,
      requirementId: d.requirementId,
      execution: exec,
      preconditions: d.preconditions,
      steps: d.steps,
      expected: d.expected,
      actual: d.actual,
      account: d.account,
      environment: { url: report.targetUrl, browser: ctx.browserOf?.(d.originalExecutionId) ?? ctx.browserOf?.(d.verificationExecutionId ?? '') },
      evidence: pairEvidence(d.evidence),
      console: d.console,
      network: d.network,
      duplicateGroup: `hybrid:${report.id}:${d.signature}`,
      occurrences: Math.max(1, d.findingIds?.length ?? 1),
      confidence: d.confidence,
      decisions: decided,
      foundAt: first,
      checkId: mine.find((r) => r.checkId)?.checkId,
      adapterId: report.adapterId,
      reproducibleEvidence: null,
      verificationDetail: { original: original.map((r) => ({ assertion: r.assertion, expected: r.expected })), verifiers },
    };
    record.reproducibleEvidence = hasReproducibleEvidence(record);
    out.push(record);
  }
  return out;
}

/** A defect counts as "accepted" for evidence purposes once the system presents it as confirmed. */
export const isAccepted = (r: Pick<DefectRecord, 'state' | 'kind'>): boolean => r.kind === 'defect' && (r.state === 'human-accepted' || r.state === 'reproduced-verified');

/** Same failure found more than once, within or across executions of one application. */
export function duplicateGroups(records: DefectRecord[]): Map<string, DefectRecord[]> {
  const groups = new Map<string, DefectRecord[]>();
  for (const r of records) groups.set(r.duplicateGroup, [...(groups.get(r.duplicateGroup) ?? []), r]);
  return groups;
}

/** Deterministic `Defect` helper kept for callers that only hold a hybrid defect. */
export type HybridDefect = Defect;
