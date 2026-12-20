import { createHash } from 'node:crypto';
import type { Comparison, Criterion, Defect, DefectStatus, EvidenceRef, Feature, FailureKind, FindingKind, FindingNote, HybridReport, Investigation, LedgerEntry, Metrics, Phase, RegressionCandidate, TestResult } from '../../shared/hybrid.ts';
import type { Finding, Severity } from '../../shared/schemas.ts';
import { GENERIC_REQUIREMENT } from './criteria.ts';
import { normalise, sameFailure } from './reconcile.ts';

/** The unified defect registry, the measurements taken from it and regression candidates. */

const PHRASE: Record<FailureKind, string> = {
  'no-effect': 'a control does nothing',
  'wrong-state': 'the state does not change as it should',
  'wrong-value': 'a shown value is wrong',
  'wrong-order': 'items are in the wrong order',
  'content-mismatch': 'the content does not match',
  'accepted-invalid': 'invalid input is accepted',
  'rejected-valid': 'valid input is rejected',
  'console-error': 'the browser reports errors',
  'layout-overflow': 'the page scrolls sideways',
};

const unique = <T>(xs: T[]) => [...new Set(xs)];

/** Behaviour, not requirement: two faults under one requirement keep two signatures. */
export function signatureOf(criterion: Criterion | undefined, r: TestResult): string {
  const behaviour = r.failure === 'no-effect' || r.failure === 'wrong-state' ? 'state' : (r.failure ?? 'failure');
  return [r.criterionId, behaviour, criterion?.multiPath ? r.path : '', r.testCase ?? '', r.failure === 'console-error' ? normalise(r.actual) : ''].join('|');
}

function severityOf(feature: Feature): { severity: Severity; priority: Defect['priority'] } {
  if (['auth.rejects-invalid', 'auth.valid-login', 'auth.logout-protection', 'cart.total', 'cart.line-subtotal', 'checkout.totals', 'order.total'].includes(feature))
    return { severity: 'critical', priority: 'P1' };
  if (feature.startsWith('cart.') || feature.startsWith('checkout.') || feature === 'order.confirmation') return { severity: 'major', priority: 'P2' };
  return { severity: 'minor', priority: 'P3' };
}

interface Group {
  signature: string;
  ai: TestResult[];
  det: TestResult[];
  assisted: TestResult[];
}

const itemsOf = (rs: TestResult[]) => unique(rs.flatMap((r) => r.failedItems));

export function buildDefects(input: {
  criteria: Criterion[];
  results: HybridReport['results'];
  suspicions: HybridReport['aiSuspicions'];
  comparisons: Comparison[];
  investigations: Investigation[];
}): Defect[] {
  const byId = new Map(input.criteria.map((c) => [c.id, c]));
  const groups: Group[] = [];
  const failing = (rs: TestResult[]) => rs.filter((r) => r.outcome === 'fail');
  const collect = (side: 'ai' | 'det' | 'assisted', rs: TestResult[]) => {
    for (const r of failing(rs)) {
      const signature = signatureOf(byId.get(r.criterionId), r);
      let group = groups.find((g) => g.signature === signature && (side === 'ai' || [...g.ai, ...g.det, ...g.assisted].some((x) => x.source !== r.source && sameFailure(x, r)) || g[side].length > 0));
      if (!group) groups.push((group = { signature, ai: [], det: [], assisted: [] }));
      group[side].push(r);
    }
  };
  collect('ai', input.results.ai);
  collect('det', input.results.deterministic);
  collect('assisted', input.results.assisted);

  const defects = groups.map((g) => toDefect(g, byId.get((g.det[0] ?? g.ai[0] ?? g.assisted[0])!.criterionId)));
  applyVerdicts(defects, input.comparisons, input.investigations, input.results.deterministic);

  // No requirement check stands behind these. Repeats of one observation are grouped; sharing a requirement alone merges nothing.
  for (const notes of groupNotes(input.suspicions)) {
    const s = notes[0]!;
    const f = s.finding;
    const kind = kindOf(s);
    const reproduced = f?.classification === 'confirmed-defect' && f.verificationStatus === 'reproduced';
    const suspected = !f || f.classification === 'suspected-defect';
    const signature = `note|${s.requirementId ?? ''}|${suspected ? normalise(s.text) : `${f.classification}|${shapeOf(f.title)}|${normalise(s.text)}`}`;
    const worst = notes.flatMap((n) => (n.finding ? [n.finding] : [])).sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))[0];
    defects.push({
      id: defectId(signature),
      signature,
      kind,
      findingIds: notes.flatMap((n) => (n.finding ? [n.finding.id] : [])),
      title: `${kind === 'defect' && !reproduced ? 'Suspected: ' : ''}${f?.title ?? s.text.slice(0, 100)}${notes.length > 1 ? ` (noted ${notes.length} times)` : ''}`,
      requirementId: s.requirementId,
      discovery: 'ai',
      status: reproduced ? 'confirmed' : 'suspected',
      awaitingReview: !reproduced,
      reviewReason: reproduced ? undefined : (NOTE_REASON[f?.discoverySource ?? ''] ?? 'Noted by the model; no assertion checked it.'),
      severity: worst?.severity ?? 'minor',
      priority: worst?.priority ?? 'P3',
      confidence: f?.confidence ?? 'low',
      account: input.results.ai[0]?.account ?? { alias: 'not recorded', role: 'not specified' },
      preconditions: f?.preconditions ?? [],
      // The title, the expectation and the steps of one finding stay together.
      steps: (f ? s : notes.at(-1)!).steps,
      expected: f?.expectedResult || (s.requirementId ? `Behaviour described by ${s.requirementId}` : 'Not stated'),
      actual: unique(notes.map((n) => (n.finding && notes.length > 1 ? `${n.finding.title}: ${n.text}` : n.text))).join(' | '),
      items: [],
      variants: [],
      resultIds: [],
      originalExecutionId: s.executionId,
      investigationIds: [],
      evidence: dedupeEvidence(notes.flatMap((n) => n.evidence)),
      console: [],
      network: [],
    });
  }
  return defects;
}

type Note = FindingNote;

const SEVERITIES: Severity[] = ['critical', 'major', 'minor', 'trivial'];
const NOTE_REASON: Record<string, string> = {
  audit: 'Found by an automatic audit; not repeated in a second session.',
  invariant: 'Found by an automatic rule; not reproduced in a second session.',
};

function kindOf(n: Note): FindingKind {
  const c = n.finding?.classification;
  return c === 'accessibility-violation' ? 'accessibility' : c === 'usability-concern' ? 'usability' : 'defect';
}

/** A title without the names and numbers in it, so one rule firing on many elements reads as one problem. */
const shapeOf = (title: string) => title.replace(/["“][^"”]*["”]?/g, '"…"').replace(/\d+/g, '#').toLowerCase();

/** Named screen elements or items in a note, such as "Last Name". */
const subjects = (text: string): string[] =>
  [...text.matchAll(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)+\b/g)].map((m) => m[0].replace(/^(The|This|That|Its|Also|But|When|After) /, '')).filter((s) => s.includes(' '));
const wordsOf = (text: string) => new Set(normalise(text).match(/[a-z]{4,}/g) ?? []);

/** The same requirement and run, and either a shared subject or mostly the same words. */
function sameNote(a: Note, b: Note): boolean {
  if (a.requirementId !== b.requirementId || a.executionId !== b.executionId) return false;
  const [x1, y1] = [a.finding, b.finding];
  if (x1?.classification !== y1?.classification) return false;
  // Audits and rules name the same items over and over, so wording and subjects would merge unrelated problems.
  if (x1 && y1 && x1.classification !== 'suspected-defect') return shapeOf(x1.title) === shapeOf(y1.title);
  const named = subjects(b.text);
  if (subjects(a.text).some((s) => named.includes(s))) return true;
  const [x, y] = [wordsOf(a.text), wordsOf(b.text)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared || 1) >= 0.6;
}

function groupNotes(notes: Note[]): Note[][] {
  const groups: Note[][] = [];
  for (const note of notes) {
    // Complete linkage prevents unrelated observations from chaining together transitively.
    const group = groups.find((g) => g.every((other) => sameNote(other, note)));
    if (group) group.push(note);
    else groups.push([note]);
  }
  return groups;
}

const defectId = (signature: string) => `D-${createHash('sha1').update(signature).digest('hex').slice(0, 8)}`;

function toDefect(g: Group, criterion: Criterion | undefined): Defect {
  const all = [...g.det, ...g.ai, ...g.assisted];
  const lead = all[0]!;
  const original = [...g.ai, ...g.det].sort((a, b) => a.at.localeCompare(b.at))[0] ?? lead;
  const discovery = g.ai.length && g.det.length ? 'both' : g.ai.length ? 'ai' : g.det.length ? 'deterministic' : 'assisted';
  const reproduced = [...g.ai, ...g.det].some((r) => r.reproduced === true);
  const flaky = g.det.some((r) => r.reproduced === false);
  const generic = lead.requirementId === GENERIC_REQUIREMENT;
  // A failure with no requirement behind it needs a person, however reliably it repeats.
  const status: DefectStatus = generic ? 'suspected' : reproduced ? 'confirmed' : flaky ? 'intermittent' : 'suspected';
  const { severity, priority } = severityOf(lead.feature);
  const phrase = lead.failure ? PHRASE[lead.failure] : 'the assertion failed';
  return {
    id: defectId(`${g.signature}|${discovery}|${itemsOf(all).join(',')}`),
    signature: g.signature,
    kind: 'defect',
    findingIds: unique(all.flatMap((r) => r.findingIds ?? [])),
    title: `${generic ? 'Unrequired behaviour' : lead.requirementId}: ${criterion?.text ?? lead.feature} — ${phrase}${criterion?.multiPath ? ` (${lead.path} page)` : ''}`,
    requirementId: generic ? undefined : lead.requirementId,
    criterionId: lead.criterionId,
    feature: lead.feature,
    discovery,
    status,
    awaitingReview: status !== 'confirmed',
    reviewReason: generic ? 'No requirement covers this.' : status === 'confirmed' ? undefined : 'It did not reproduce, or reproduction was not attempted.',
    severity,
    priority,
    confidence: status === 'confirmed' ? 'high' : 'medium',
    account: lead.account,
    preconditions: lead.preconditions,
    steps: lead.steps,
    expected: lead.expected,
    actual: lead.actual,
    items: itemsOf(all),
    variants: unique(all.flatMap((r) => (r.variant ? [r.variant] : []))),
    path: criterion?.multiPath ? lead.path : undefined,
    resultIds: all.map((r) => r.id),
    originalExecutionId: original.executionId,
    verificationExecutionId: g.det[0]?.executionId,
    investigationIds: [],
    evidence: dedupeEvidence(all.flatMap((r) => r.evidence)),
    console: unique(all.flatMap((r) => r.console)).slice(0, 5),
    network: unique(all.flatMap((r) => r.network)).slice(0, 5),
  };
}

function dedupeEvidence(refs: EvidenceRef[]): EvidenceRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => !seen.has(`${r.executionId}/${r.file}`) && seen.add(`${r.executionId}/${r.file}`)).slice(0, 12);
}

/** Disagreements and investigation outcomes. A reproducible deterministic failure is never removed or downgraded. */
function applyVerdicts(defects: Defect[], comparisons: Comparison[], investigations: Investigation[], deterministic: TestResult[]) {
  for (const d of defects) {
    const cells = comparisons.filter((c) => [...c.ai.resultIds, ...c.deterministic.resultIds].some((id) => d.resultIds.includes(id)));
    const solid = d.discovery !== 'ai' && deterministic.some((r) => d.resultIds.includes(r.id) && r.reproduced === true);
    if (cells.some((c) => c.category === 'potential-false-positive')) {
      d.awaitingReview = true;
      d.reviewReason = 'The AI reported a failure where the deterministic check passed.';
      d.confidence = 'medium';
    }
    for (const inv of investigations.filter((i) => cells.some((c) => c.key === i.comparisonKey))) {
      d.investigationIds.push(inv.id);
      if (inv.resolution === 'confirmed') {
        // Settled by the gate on deterministic evidence alone: no reinvestigation took place.
        d.status = inv.aiAttempts > 0 ? 'confirmed-by-reinvestigation' : 'confirmed';
        d.awaitingReview = false;
        d.reviewReason = undefined;
        d.confidence = 'high';
      } else if (inv.resolution === 'unresolved') {
        d.awaitingReview = true;
        d.reviewReason = inv.reason;
      } else if (!solid) {
        d.status = inv.resolution === 'false-positive' ? 'suspected-false-positive' : inv.resolution;
        d.awaitingReview = true;
        d.reviewReason = inv.reason;
        d.confidence = 'low';
      } else {
        d.awaitingReview = true;
        d.reviewReason = inv.reason;
      }
    }
  }
}

/* ---------- Accounting ---------- */

/**
 * Follows every recorded finding to the entry that carries it. `listed-only`
 * findings describe the testing, not the application, and are named in the report.
 */
export function buildLedger(recorded: Array<Pick<LedgerEntry, 'findingId' | 'title' | 'classification' | 'actual'>>, defects: Defect[], results: TestResult[]): LedgerEntry[] {
  const about: Finding['classification'][] = ['automation-failure', 'environment-issue', 'inconclusive', 'observation', 'blocked-test'];
  return recorded.map(({ findingId, title, classification, actual }) => {
    const entry = { findingId, title, classification, actual };
    const defect = defects.find((d) => d.findingIds?.includes(findingId));
    if (defect) return { ...entry, destination: 'finding', ref: defect.id };
    const result = results.find((r) => r.findingIds?.includes(findingId));
    if (about.includes(classification)) return result ? { ...entry, destination: 'check-result', ref: result.id } : { ...entry, destination: 'listed-only' };
    return { ...entry, destination: 'missing' };
  });
}

/* ---------- Metrics ---------- */

export interface GroundTruth {
  requirementId: string;
  feature?: Feature;
}

/** Precision and recall of one discovery channel. Only meaningful with an independently established defect list. */
export function accuracy(defects: Defect[], truth: GroundTruth[], by: 'ai' | 'deterministic' | 'any') {
  const mine = defects.filter((d) => (d.kind ?? 'defect') === 'defect').filter((d) => by === 'any' || d.discovery === 'both' || d.discovery === by);
  const matches = (d: Defect, t: GroundTruth) => d.requirementId === t.requirementId && (!t.feature || d.feature === t.feature);
  const tp = mine.filter((d) => truth.some((t) => matches(d, t))).length;
  const found = truth.filter((t) => mine.some((d) => matches(d, t))).length;
  const precision = mine.length ? tp / mine.length : null;
  const recall = truth.length ? found / truth.length : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  return { precision, recall, f1 };
}

export function buildMetrics(input: {
  defects: Defect[];
  comparisons: Comparison[];
  investigations: Investigation[];
  independentlyVerified: number;
  criteria: number;
  phases: Phase[];
  truth?: GroundTruth[];
}): Metrics {
  const { defects, phases } = input;
  const sum = (k: 'durationMs' | 'inputTokens' | 'outputTokens' | 'costUsd') => phases.reduce((s, p) => s + p[k], 0);
  const by = (...d: Array<Defect['discovery']>) => defects.filter((x) => (x.kind ?? 'defect') === 'defect' && d.includes(x.discovery)).length;
  const defectKind = (d: Defect) => (d.kind ?? 'defect') === 'defect';
  const confirmed = defects.filter((d) => defectKind(d) && (d.status === 'confirmed' || d.status === 'confirmed-by-reinvestigation')).length;
  const suspected = defects.filter((d) => defectKind(d) && d.status === 'suspected').length;
  const kind = (k: FindingKind) => defects.filter((d) => (d.kind ?? 'defect') === k).length;
  const discrepancies = input.comparisons.filter((c) => c.needsInvestigation).length;
  const resolved = input.investigations.filter((i) => i.status === 'resolved').length;
  const cost = Math.round(sum('costUsd') * 1e6) / 1e6;
  const exploration = phases.find((p) => p.name === 'exploration')?.costUsd ?? 0;
  const investigating = phases.find((p) => p.name === 'investigation')?.costUsd ?? 0;
  return {
    aiFindings: by('ai', 'both'),
    deterministicFindings: by('deterministic', 'both'),
    overlapping: by('both'),
    addedByVerification: by('deterministic'),
    discrepancies,
    resolved,
    remaining: Math.max(0, discrepancies - resolved),
    confirmedDefects: confirmed,
    suspectedDefects: suspected,
    accessibilityFindings: kind('accessibility'),
    usabilityFindings: kind('usability'),
    verifiedCriterionCoveragePct: input.criteria ? Math.round((input.independentlyVerified / input.criteria) * 1000) / 10 : 0,
    durationMs: sum('durationMs'),
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    costUsd: cost,
    costPerConfirmedDefectUsd: confirmed ? Math.round((cost / confirmed) * 1e4) / 1e4 : null,
    accuracy: input.truth ? { ...accuracy(defects, input.truth, 'ai'), basis: 'Independent AI discoveries against the supplied ground truth' } : null,
    accuracyNote: input.truth
      ? 'Only the AI’s own discoveries count; verification and assisted reinvestigation are excluded.'
      : 'No independent ground truth for this application, so precision, recall and F1 are not calculated.',
    savings: {
      observedUsd: null,
      projectedUsd: investigating > 0 && exploration > 0 ? Math.round((exploration - investigating) * 1e4) / 1e4 : null,
      note:
        investigating > 0 && exploration > 0
          ? 'Projected, not observed: it assumes the alternative was repeating the whole exploration.'
          : 'No saving is claimed: nothing was measured against an alternative.',
    },
  };
}

/* ---------- Regression candidates ---------- */

export function buildCandidates(input: {
  defects: Defect[];
  results: HybridReport['results'];
  comparisons: Comparison[];
  requirements: HybridReport['requirements'];
  targetUrl: string;
  adapterId?: string;
}): RegressionCandidate[] {
  const all = [...input.results.deterministic, ...input.results.ai];
  const objective = (id: string) => input.requirements.find((r) => r.id === id)?.text ?? 'No requirement states this behaviour.';
  const make = (id: string, r: TestResult, extra: Partial<RegressionCandidate>): RegressionCandidate => ({
    id,
    requirementId: r.requirementId,
    objective: objective(r.requirementId),
    preconditions: r.preconditions,
    testData: r.testData || 'None',
    steps: r.steps,
    expected: r.expected,
    assertions: [r.expected],
    evidence: r.evidence.slice(0, 4),
    priority: 'P3',
    checkId: r.source === 'deterministic' ? r.checkId : undefined,
    targetUrl: input.targetUrl,
    adapterId: input.adapterId,
    ...extra,
  });
  const out: RegressionCandidate[] = [];
  for (const d of input.defects.filter((x) => x.status === 'confirmed' || x.status === 'confirmed-by-reinvestigation')) {
    const r = all.find((x) => d.resultIds.includes(x.id) && x.outcome === 'fail');
    if (r) out.push(make(`C-${d.id.slice(2)}`, r, { defectId: d.id, priority: d.priority, expected: d.expected, assertions: [d.expected] }));
  }
  // Strong AI scenarios with no independent automation are worth keeping, but a person has to write them.
  const unverified = input.comparisons.filter((c) => c.category === 'ai-only' && c.ai.outcome === 'pass');
  for (const c of unverified.slice(0, 5)) {
    const r = input.results.ai.find((x) => c.ai.resultIds.includes(x.id) && x.weaknesses.length === 0);
    if (r) out.push(make(`C-${createHash('sha1').update(c.key).digest('hex').slice(0, 8)}`, r, {}));
  }
  return out;
}
