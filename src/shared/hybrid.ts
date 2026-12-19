import { z } from 'zod';
import type { Account, Finding, Requirement, Severity } from './schemas.ts';

/**
 * Data model of hybrid verification: what each source tested, how the two were
 * compared, what was investigated afterwards and what a person decided later.
 */

/** `assisted` = found by the AI only after being shown a discrepancy. It never counts as independent AI work. */
export type Source = 'ai' | 'deterministic' | 'assisted';
export type Outcome = 'pass' | 'fail' | 'blocked' | 'inconclusive';
export type PageKind = 'login' | 'listing' | 'detail' | 'cart' | 'checkout' | 'confirmation' | 'other';

export type Feature =
  | 'auth.valid-login'
  | 'auth.rejects-invalid'
  | 'auth.logout-protection'
  | 'listing.completeness'
  | 'listing.sort'
  | 'listing.images'
  | 'detail.consistency'
  | 'cart.add'
  | 'cart.remove'
  | 'cart.persistence'
  | 'cart.line-subtotal'
  | 'cart.total'
  | 'cart.quantity-bounds'
  | 'checkout.required-fields'
  | 'checkout.email-format'
  | 'checkout.accepts-valid'
  | 'checkout.totals'
  | 'order.confirmation'
  | 'order.total'
  | 'search.match'
  | 'search.empty'
  | 'health.console'
  | 'layout.responsive'
  | 'other';

export type FailureKind =
  | 'no-effect'
  | 'wrong-state'
  | 'wrong-value'
  | 'wrong-order'
  | 'content-mismatch'
  | 'accepted-invalid'
  | 'rejected-valid'
  | 'console-error'
  | 'layout-overflow';

/** Why a passing assertion does not establish what it was recorded against. */
export type Weakness =
  | 'visibility-only'
  | 'navigation-only'
  | 'unrelated-assertion'
  | 'single-item'
  | 'single-path'
  | 'missing-variants'
  | 'missing-cases';

/** One acceptance criterion derived from a requirement. */
export interface Criterion {
  id: string;
  requirementId: string;
  feature: Feature;
  text: string;
  /** Named variants that must all be exercised (e.g. sort orders). */
  variants: string[];
  /** Named input cases that must all be exercised (e.g. each required field left empty). */
  cases: string[];
  everyItem: boolean;
  /** The behaviour can be reached by more than one interaction path, each tracked separately. */
  multiPath: boolean;
}

export interface EvidenceRef {
  /** `runs` = data/runs/<executionId>, `hybrid` = data/hybrid/<executionId>. */
  store: 'runs' | 'hybrid';
  executionId: string;
  file: string;
  caption: string;
}

export interface TestResult {
  id: string;
  /** Findings of the source run that this result states again. */
  findingIds?: string[];
  source: Source;
  executionId: string;
  requirementId: string;
  criterionId: string;
  feature: Feature;
  outcome: Outcome;
  variant?: string;
  testCase?: string;
  path: PageKind;
  /** Items the assertion exercised, and the subset that failed. */
  items: string[];
  failedItems: string[];
  account: Account;
  origin: string;
  /** Version of the application under test, when the operator supplies it. */
  appVersion: string;
  testData: string;
  preconditions: string[];
  expected: string;
  actual: string;
  assertion: string;
  weaknesses: Weakness[];
  failure?: FailureKind;
  /** Why it could not be concluded. */
  reason?: string;
  steps: string[];
  /** true: failed again in a fresh session. false: did not. null: not attempted. */
  reproduced: boolean | null;
  evidence: EvidenceRef[];
  console: string[];
  network: string[];
  at: string;
  /** Deterministic check that can run this again. */
  checkId?: string;
}

export type Category =
  | 'verified-pass'
  | 'partial-pass'
  | 'matching-failure'
  | 'different-failures'
  | 'potential-false-negative'
  | 'potential-false-positive'
  | 'missed-by-ai'
  | 'deterministic-only'
  | 'ai-only'
  | 'unresolved'
  | 'non-equivalent';

export interface Side {
  outcome: Outcome | 'untested';
  resultIds: string[];
  items: string[];
}

export interface Comparison {
  key: string;
  criterionId: string;
  requirementId: string;
  feature: Feature;
  variant?: string;
  testCase?: string;
  path?: PageKind;
  category: Category;
  ai: Side;
  deterministic: Side;
  /** Both sources exercised the same items and reached opposite verdicts. */
  contradiction: boolean;
  needsInvestigation: boolean;
  reasons: string[];
}

export type Resolution = 'confirmed' | 'false-positive' | 'intermittent' | 'automation-failure' | 'unresolved';

export interface Investigation {
  id: string;
  comparisonKey: string;
  category: Category;
  resolution: Resolution;
  /** How it ended: resolved, gave up within limits, or never started. */
  status: 'resolved' | 'unresolved' | 'skipped';
  reason: string;
  deterministicRerun?: Outcome;
  aiAttempts: number;
  actions: number;
  costUsd: number;
  durationMs: number;
  /** Execution ids of the AI reinvestigation runs. */
  runIds: string[];
  aiSummary?: string;
  /** v2 expected-value gate: why paid AI work was or was not started. */
  gate?: { decision: 'skip' | 'ask-ai'; reason: string };
  /** Tokens used by AI reinvestigation for this discrepancy. */
  tokens?: number;
  /** Failures the reinvestigation found that no earlier result had. */
  newDiscoveries?: number;
}

export type DefectStatus = 'confirmed' | 'confirmed-by-reinvestigation' | 'suspected' | 'suspected-false-positive' | 'intermittent' | 'automation-failure';

/** What sort of problem a finding is. Only `defect` counts towards the defect totals. */
export type FindingKind = 'defect' | 'accessibility' | 'usability';

export interface Defect {
  id: string;
  /** Absent in reports saved before findings of every kind were carried over: `defect`. */
  kind?: FindingKind;
  /** Findings of the exploration run this entry stands for. */
  findingIds?: string[];
  signature: string;
  title: string;
  requirementId?: string;
  criterionId?: string;
  feature?: Feature;
  /**
   * Who found it without being told. Reinvestigation never changes this, and a
   * failure first seen during reinvestigation is `assisted`.
   */
  discovery: 'ai' | 'deterministic' | 'both' | 'assisted';
  status: DefectStatus;
  awaitingReview: boolean;
  reviewReason?: string;
  severity: Severity;
  priority: 'P1' | 'P2' | 'P3' | 'P4';
  confidence: 'high' | 'medium' | 'low';
  account: Account;
  preconditions: string[];
  steps: string[];
  expected: string;
  actual: string;
  items: string[];
  variants: string[];
  path?: PageKind;
  resultIds: string[];
  originalExecutionId: string;
  verificationExecutionId?: string;
  investigationIds: string[];
  evidence: EvidenceRef[];
  console: string[];
  network: string[];
}

export type CoverageStatus = 'not-tested' | 'partially-tested' | 'passed' | 'failed' | 'blocked' | 'inconclusive';

export interface CoverageRow {
  criterionId: string;
  requirementId: string;
  text: string;
  ai: CoverageStatus;
  deterministic: CoverageStatus;
  combined: CoverageStatus;
  independentlyVerified: boolean;
  /** Why the AI's passes do not fully establish the criterion. */
  aiWeaknesses: Weakness[];
  /** Variants, cases, paths or items no strong assertion has exercised. */
  untested: string[];
}

export interface CoverageTotals {
  criteria: number;
  attempted: number;
  ai: number;
  deterministic: number;
  independentlyVerified: number;
  combined: number;
}

export interface Phase {
  name: 'exploration' | 'verification' | 'reconciliation' | 'investigation';
  status: 'completed' | 'skipped' | 'stopped' | 'failed';
  durationMs: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  note?: string;
}

export interface Metrics {
  aiFindings: number;
  deterministicFindings: number;
  overlapping: number;
  addedByVerification: number;
  discrepancies: number;
  resolved: number;
  remaining: number;
  confirmedDefects: number;
  suspectedDefects: number;
  /** Not counted as suspected defects. Absent in earlier reports. */
  accessibilityFindings?: number;
  usabilityFindings?: number;
  verifiedCriterionCoveragePct: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costPerConfirmedDefectUsd: number | null;
  /** Only with independent ground truth; never derived from the run itself. */
  accuracy: null | { precision: number | null; recall: number | null; f1: number | null; basis: string };
  accuracyNote: string;
  savings: { observedUsd: number | null; projectedUsd: number | null; note: string };
}

export interface RegressionCandidate {
  id: string;
  defectId?: string;
  requirementId: string;
  objective: string;
  preconditions: string[];
  testData: string;
  steps: string[];
  expected: string;
  assertions: string[];
  evidence: EvidenceRef[];
  priority: 'P1' | 'P2' | 'P3' | 'P4';
  /** Deterministic check that automates it; absent = a person has to write the test. */
  checkId?: string;
  targetUrl: string;
  adapterId?: string;
}

export const ModeSchema = z.enum(['verify', 'explore', 'hybrid', 'investigate', 'reconcile']);
export type Mode = z.infer<typeof ModeSchema>;

export const LimitsSchema = z.object({
  maxAttemptsPerDiscrepancy: z.number().int().min(0).max(5).default(2),
  maxActionsPerDiscrepancy: z.number().int().min(1).max(60).default(25),
  maxUsdPerInvestigation: z.number().min(0).max(5).default(0.5),
  maxInvestigations: z.number().int().min(0).max(50).default(12),
  maxDurationMs: z.number().int().min(1000).max(3_600_000).default(1_800_000),
  /** Share of the execution budget kept back for investigations. */
  investigationReserve: z.number().min(0).max(0.9).default(0.3),
  maxEvidenceAgeDays: z.number().min(0).max(3650).default(30),
  /** v2: stop an investigation once its AI runs have used this many tokens. */
  maxTokensPerInvestigation: z.number().int().min(1000).max(5_000_000).default(250_000),
  /**
   * v2: expected-value gating. When on, paid AI work starts only where it can add
   * information (no deterministic re-confirmation, no coverage-only gaps). Off
   * reproduces the version-1 behaviour for comparison.
   */
  gate: z.boolean().default(true),
});
export type Limits = z.infer<typeof LimitsSchema>;

export const ReviewSchema = z.object({
  target: z.enum(['defect', 'candidate', 'comparison']),
  id: z.string().min(1).max(200),
  action: z.enum(['approve', 'reject', 'reclassify', 'duplicate']),
  classification: z
    .enum(['confirmed', 'suspected', 'suspected-false-positive', 'intermittent', 'automation-failure', 'not-a-defect'])
    .optional(),
  note: z.string().max(1000).optional(),
  /** `duplicate` only: the defect this one repeats. */
  duplicateOf: z.string().max(200).optional(),
  /** When the reviewer opened the item. Review time is reported only where this was recorded. */
  openedAt: z.iso.datetime().optional(),
});
export type ReviewInput = z.infer<typeof ReviewSchema>;
export type Review = ReviewInput & { at: string };

export interface SourceRecord {
  role: 'ai' | 'deterministic' | 'replay' | 'parent';
  executionId: string;
  label: string;
  /** Hash of the source file when it was read; sources are never written to. */
  sha256?: string;
  live: boolean;
  /** Chosen without knowledge of the other source's results. */
  independent: boolean;
}

export interface FindingNote {
  executionId: string;
  requirementId?: string;
  text: string;
  steps: string[];
  evidence: EvidenceRef[];
  /** What the run itself said about the finding. Absent in earlier reports. */
  finding?: Pick<Finding, 'id' | 'title' | 'classification' | 'severity' | 'priority' | 'confidence' | 'expectedResult' | 'verificationStatus' | 'preconditions' | 'discoverySource'>;
}

export interface LedgerEntry {
  findingId: string;
  title: string;
  classification: Finding['classification'];
  actual: string;
  /** `missing` should never happen; it is reported loudly when it does. */
  destination: 'finding' | 'check-result' | 'listed-only' | 'missing';
  /** The registry entry or check result that carries it. */
  ref?: string;
}

export interface HybridReport {
  schemaVersion: 1;
  id: string;
  mode: Mode;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  stopReason: string;
  label?: string;
  targetUrl: string;
  account: Account;
  appVersion: string;
  adapterId?: string;
  createdAt: string;
  finishedAt?: string;
  limits: Limits;
  budgetUsd: number;
  requirements: Requirement[];
  criteria: Criterion[];
  sources: SourceRecord[];
  results: { ai: TestResult[]; deterministic: TestResult[]; assisted: TestResult[] };
  /** Findings no requirement check stands behind; never merged into checked findings. */
  aiSuspicions: FindingNote[];
  /** Every finding the exploration recorded and where it ended up. Absent in earlier reports. */
  findingLedger?: LedgerEntry[];
  comparisons: Comparison[];
  investigations: Investigation[];
  defects: Defect[];
  coverage: { rows: CoverageRow[]; totals: CoverageTotals };
  candidates: RegressionCandidate[];
  phases: Phase[];
  metrics: Metrics;
  notices: string[];
  /** v2: what reinvestigation added, reported apart from what it cost. */
  incremental?: IncrementalValue;
}

export interface IncrementalValue {
  aiRuns: number;
  spendUsd: number;
  tokens: number;
  newDiscoveries: number;
  /** Investigations whose only result was re-confirming what deterministic evidence had established. */
  reconfirmations: number;
  skippedByGate: number;
}
