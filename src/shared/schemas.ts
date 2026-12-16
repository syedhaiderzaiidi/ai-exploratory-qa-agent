import { z } from 'zod';

/* ---------- Run configuration (what a user submits) ---------- */

export const ProviderIdSchema = z.enum(['deterministic', 'anthropic']);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const ViewportSchema = z.object({
  width: z.number().int().min(320).max(1920),
  height: z.number().int().min(480).max(1440),
});
export type Viewport = z.infer<typeof ViewportSchema>;

export const ScopeSchema = z.object({
  /** Path prefixes inside the authorized origin the agent may visit. Empty = whole origin. */
  pathPrefixes: z.array(z.string().startsWith('/')).max(20).default([]),
  allowFormSubmission: z.boolean().default(true),
  checkResponsive: z.boolean().default(true),
});

/** A test account as it may appear in reports: an alias and a role, never credentials. */
export const AccountSchema = z.object({ alias: z.string().trim().min(1).max(60), role: z.string().trim().max(80) });
export type Account = z.infer<typeof AccountSchema>;

export const RunConfigSchema = z.object({
  targetUrl: z.url({ protocol: /^https?$/ }),
  requirements: z.string().trim().min(10).max(20_000),
  gherkin: z.string().max(20_000).optional(),
  objectives: z.string().max(4_000).optional(),
  credentials: z
    .object({ username: z.string().min(1).max(200), password: z.string().min(1).max(200) })
    .optional(),
  account: z.object({ alias: z.string().trim().max(60).optional(), role: z.string().trim().max(80).optional() }).optional(),
  maxSteps: z.number().int().min(1).max(150).default(20),
  budgetUsd: z.number().min(0).max(15).default(0),
  scope: ScopeSchema.default({ pathPrefixes: [], allowFormSubmission: true, checkResponsive: true }),
  provider: ProviderIdSchema.default('deterministic'),
  model: z.string().max(80).optional(),
  seed: z.number().int().optional(),
  label: z.string().max(120).optional(),
  /**
   * v2 execution strategy. 'structured' (default) adds QA heuristics, the coverage model,
   * invariants and audits; 'direct' is minimal orchestration for comparison.
   */
  strategy: z.enum(['direct', 'structured']).default('structured'),
  /** Viewports to cover, in order; narrower ones get a reserved share of the steps. */
  viewports: z.array(z.enum(['desktop', 'tablet', 'mobile'])).min(1).max(3).default(['desktop', 'mobile']),
  /** Deterministic layout, accessibility and keyboard audits (no model cost). */
  audits: z.boolean().default(true),
  /** Stop after this many consecutive actions that leave the page exactly as it was. */
  maxUnchangedStates: z.number().int().min(2).max(50).default(6),
});
export type RunConfigInput = z.input<typeof RunConfigSchema>;
export type RunConfig = z.output<typeof RunConfigSchema>;

/* ---------- Requirements and plan ---------- */

export const RequirementSchema = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9-]{1,40}$/),
  text: z.string(),
  category: z.enum(['auth', 'search', 'cart', 'checkout', 'ui', 'responsive', 'navigation', 'general']),
});
export type Requirement = z.infer<typeof RequirementSchema>;

export const TechniqueSchema = z.enum([
  'positive',
  'negative',
  'boundary',
  'edge',
  'validation',
  'authentication',
  'navigation',
  'ui-consistency',
  'responsive',
  'error-handling',
  'console',
  'network',
]);

export const PlanItemSchema = z.object({
  id: z.string(),
  title: z.string().max(200),
  requirementIds: z.array(z.string()).min(1),
  technique: TechniqueSchema,
  risk: z.enum(['high', 'medium', 'low']),
  rationale: z.string().max(300),
});
export type PlanItem = z.infer<typeof PlanItemSchema>;

export const TestPlanSchema = z.object({ items: z.array(PlanItemSchema).min(1).max(40) });
export type TestPlan = z.infer<typeof TestPlanSchema>;

/* ---------- Observation (untrusted page data, already redacted) ---------- */

export const ElementSchema = z.object({
  ref: z.string(),
  tag: z.string(),
  role: z.string(),
  name: z.string(),
  inputType: z.string().optional(),
  value: z.string().optional(),
  href: z.string().optional(),
  disabled: z.boolean().optional(),
  /** Dropdown choices as "value: label". */
  options: z.array(z.string()).optional(),
  /** The listed item or basket line this control belongs to. */
  item: z.string().optional(),
});
export type ObservedElement = z.infer<typeof ElementSchema>;

export const TableSchema = z.object({
  headers: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  footer: z.array(z.array(z.string())),
});
export type ObservedTable = z.infer<typeof TableSchema>;

export const ObservationSchema = z.object({
  url: z.string(),
  title: z.string(),
  headings: z.array(z.string()),
  alerts: z.array(z.string()),
  statusMessages: z.array(z.string()),
  textExcerpt: z.string(),
  /** Text of the header, footer and pop-up messages outside the main content. */
  outsideText: z.string().optional(),
  elements: z.array(ElementSchema),
  tables: z.array(TableSchema),
  listItems: z.array(z.string()),
  /** Price text aligned with listItems, when an application adapter provides it. */
  listPrices: z.array(z.string()).optional(),
  viewport: ViewportSchema,
  horizontalOverflowPx: z.number(),
  newConsoleErrors: z.array(z.string()),
  newNetworkFailures: z.array(z.string()),
  /** v2: form fields with validity and limits (compact). */
  fields: z.array(z.string()).optional(),
  /** v2: messages that appeared since the previous observation. */
  newMessages: z.array(z.string()).optional(),
  /** v2: visible busy indicators, open dialogs, small counters, item quantities, focus. */
  busy: z.array(z.string()).optional(),
  dialogs: z.array(z.string()).optional(),
  counters: z.array(z.string()).optional(),
  quantities: z.array(z.string()).optional(),
  focus: z.string().optional(),
  /** v2: what the last action changed, in a sentence or two. */
  lastChange: z.string().optional(),
  /** v2: problems the deterministic audits and invariants found on this state. */
  detected: z.array(z.string()).optional(),
});
export type Observation = z.infer<typeof ObservationSchema>;

/* ---------- Agent actions (the only things a provider may request) ---------- */

export const CheckTypeSchema = z.enum([
  'line_subtotals_consistent',
  'total_equals_sum',
  'search_results_match',
  'submission_rejected',
  'submission_accepted',
  'text_visible',
  'text_absent',
  'list_order',
  'url_contains',
  'no_console_errors',
  'no_failed_requests',
  'no_horizontal_overflow',
  'order_total_matches_cart',
  'action_had_effect',
  'quantity_changed_by',
  'field_retains_value',
  'no_layout_issues',
  'accessibility_scan',
]);
export type CheckType = z.infer<typeof CheckTypeSchema>;

const rationale = z.string().max(300);
const scenarioId = z.string().max(40).optional();

export const AgentActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('navigate'), url: z.string().max(2000), rationale, scenarioId }),
  z.object({ type: z.literal('click'), ref: z.string().max(20), rationale, scenarioId }),
  /** Two clicks in quick succession, to test duplicate-submission handling. */
  z.object({ type: z.literal('double_click'), ref: z.string().max(20), rationale, scenarioId }),
  /** Browser back, forward or reload. */
  z.object({ type: z.literal('history'), direction: z.enum(['back', 'forward', 'reload']), rationale, scenarioId }),
  z.object({ type: z.literal('fill'), ref: z.string().max(20), value: z.string().max(500), rationale, scenarioId }),
  z.object({ type: z.literal('press'), key: z.enum(['Enter', 'Tab', 'Escape', 'Space', 'ArrowDown', 'ArrowUp']), rationale, scenarioId }),
  z.object({ type: z.literal('set_viewport'), width: z.number().int(), height: z.number().int(), rationale, scenarioId }),
  z.object({
    type: z.literal('check'),
    checkType: CheckTypeSchema,
    requirementId: z.string().max(60),
    params: z.object({ query: z.string().max(200).optional(), text: z.string().max(200).optional() }).default({}),
    rationale,
    scenarioId,
  }),
  z.object({
    type: z.literal('note'),
    requirementId: z.string().max(60).optional(),
    summary: z.string().max(500),
    rationale,
    scenarioId,
  }),
  /**
   * v2: the model reports something it judges wrong, with expected and actual.
   * Recorded with a screenshot as a suspected finding; it is never confirmed by the model's word alone.
   */
  z.object({
    type: z.literal('suspect'),
    requirementId: z.string().max(60).optional(),
    category: z.enum(['functional', 'data', 'calculation', 'navigation', 'content', 'visual', 'usability', 'accessibility', 'performance', 'other']),
    title: z.string().max(160),
    expected: z.string().max(300),
    actual: z.string().max(300),
    basis: z.enum(['requirement', 'inferred']),
    rationale,
    scenarioId,
  }),
  z.object({
    type: z.literal('skip'),
    requirementId: z.string().max(60),
    reason: z.string().max(300),
    rationale,
    scenarioId,
  }),
  z.object({ type: z.literal('finish'), summary: z.string().max(1000), rationale, scenarioId }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

/* ---------- Results ---------- */

export const CheckResultSchema = z.object({
  stepIndex: z.number().int(),
  checkType: CheckTypeSchema,
  requirementId: z.string(),
  scenarioId: z.string().optional(),
  /** 'inconclusive': the evidence supports neither verdict (v2). 'error': the check could not run. */
  status: z.enum(['pass', 'fail', 'error', 'inconclusive']),
  expected: z.string(),
  actual: z.string(),
  url: z.string(),
  /** v2: how much this result proves (see strategy/coverage.ts). */
  strength: z.enum(['none', 'weak', 'moderate', 'strong']).optional(),
  /** v2: viewport class when the check ran. */
  viewportName: z.string().optional(),
});
export type CheckResult = z.infer<typeof CheckResultSchema>;

export const UsageSchema = z.object({
  calls: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  estimatedCostUsd: z.number(),
  actualCostUsd: z.number(),
  /** true when no paid provider was involved (deterministic harness). */
  mock: z.boolean(),
  /** v2: prompt-cache reads and writes, already included in inputTokens. */
  cacheReadTokens: z.number().int().optional(),
  cacheWriteTokens: z.number().int().optional(),
  /** v2: usage split by run phase (plan, explore, mobile, …). */
  byPhase: z
    .record(z.string(), z.object({ calls: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int(), cacheReadTokens: z.number().int(), costUsd: z.number() }))
    .optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const StepRecordSchema = z.object({
  index: z.number().int(),
  timestamp: z.string(),
  action: AgentActionSchema,
  outcome: z.enum(['ok', 'rejected', 'error']),
  message: z.string().optional(),
  /** Element the action targeted, used to replay the step in a fresh session. */
  target: ElementSchema.optional(),
  urlBefore: z.string(),
  urlAfter: z.string(),
  pageSummary: z.string(),
  screenshot: z.string().optional(),
  consoleErrors: z.array(z.string()),
  networkFailures: z.array(z.string()),
  durationMs: z.number(),
});
export type StepRecord = z.infer<typeof StepRecordSchema>;

export const SeveritySchema = z.enum(['critical', 'major', 'minor', 'trivial']);
export type Severity = z.infer<typeof SeveritySchema>;
/** Screenshots around one interaction; `step` is the written step's number. */
export const EvidenceSchema = z.object({ step: z.number().int(), caption: z.string(), before: z.string().optional(), after: z.string().optional() });
export type Evidence = z.infer<typeof EvidenceSchema>;

export const FindingSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  classification: z.enum([
    'confirmed-defect',
    'suspected-defect',
    'accessibility-violation',
    'usability-concern',
    'automation-failure',
    'environment-issue',
    'inconclusive',
    'observation',
    'blocked-test',
  ]),
  severity: SeveritySchema,
  priority: z.enum(['P1', 'P2', 'P3', 'P4']),
  confidence: z.enum(['high', 'medium', 'low']),
  verificationStatus: z.enum(['reproduced', 'not-reproduced', 'not-attempted']),
  requirementId: z.string().optional(),
  checkType: CheckTypeSchema.optional(),
  applicationUrl: z.string(),
  preconditions: z.array(z.string()),
  reproductionSteps: z.array(z.string()),
  account: AccountSchema.optional(),
  /** True when exactly these written steps were replayed and failed again. */
  stepsVerified: z.boolean().optional(),
  evidence: z.array(EvidenceSchema).optional(),
  expectedResult: z.string(),
  actualResult: z.string(),
  screenshot: z.string().optional(),
  consoleErrors: z.array(z.string()),
  networkErrors: z.array(z.string()),
  browser: z.string(),
  viewport: ViewportSchema,
  timestamp: z.string(),
  /* ---- v2 reporting fields (optional so earlier reports still load) ---- */
  /** Who is affected and how, in one sentence. */
  businessImpact: z.string().optional(),
  /** What found it: a model check, a model suspicion, an invariant, an audit, the sweep. */
  discoverySource: z.enum(['ai-check', 'ai-suspicion', 'invariant', 'audit', 'sweep', 'ai-note']).optional(),
  /** How the verdict was reached. */
  validationMethod: z.string().optional(),
  /** Whether the expectation is written in a requirement or inferred from convention. */
  basis: z.enum(['explicit', 'inferred']).optional(),
  evidenceQuality: z.enum(['strong', 'moderate', 'weak']).optional(),
  /** Failure signature used to merge duplicates. */
  signature: z.string().optional(),
  /** Other findings merged into this one, and how many times it was seen. */
  relatedFindings: z.array(z.string()).optional(),
  occurrences: z.number().int().optional(),
  viewportName: z.string().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const ScenarioResultSchema = z.object({
  planItemId: z.string(),
  title: z.string(),
  requirementIds: z.array(z.string()),
  status: z.enum(['passed', 'failed', 'blocked', 'not-run']),
  checks: z.number().int(),
});
export type ScenarioResult = z.infer<typeof ScenarioResultSchema>;

export const RunStatusSchema = z.enum(['queued', 'running', 'completed', 'cancelled', 'failed', 'blocked', 'interrupted']);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunReportSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  label: z.string().optional(),
  account: AccountSchema.optional(),
  status: RunStatusSchema,
  failureKind: z.enum(['infrastructure', 'provider', 'policy', 'budget']).optional(),
  error: z.string().optional(),
  config: z.object({
    targetUrl: z.string(),
    requirements: z.string(),
    gherkin: z.string().optional(),
    objectives: z.string().optional(),
    credentialsProvided: z.boolean(),
    maxSteps: z.number(),
    budgetUsd: z.number(),
    scope: ScopeSchema,
    provider: ProviderIdSchema,
    model: z.string().optional(),
    seed: z.number().optional(),
    strategy: z.enum(['direct', 'structured']).optional(),
    viewports: z.array(z.enum(['desktop', 'tablet', 'mobile'])).optional(),
  }),
  provider: z.object({ id: ProviderIdSchema, label: z.string(), model: z.string().optional(), live: z.boolean() }),
  requirements: z.array(RequirementSchema),
  plan: TestPlanSchema.optional(),
  steps: z.array(StepRecordSchema),
  checks: z.array(CheckResultSchema),
  scenarios: z.array(ScenarioResultSchema),
  findings: z.array(FindingSchema),
  summary: z.object({
    scenariosAttempted: z.number(),
    passed: z.number(),
    failed: z.number(),
    blocked: z.number(),
    confirmedDefects: z.number(),
    suspectedDefects: z.number(),
    observations: z.number(),
    requirementsCovered: z.number(),
    requirementsTotal: z.number(),
    coveragePct: z.number(),
    agentSummary: z.string().optional(),
    stopReason: z.string(),
    reproductionAttempted: z.boolean(),
  }),
  usage: UsageSchema,
  environment: z.object({ browser: z.string(), playwright: z.string(), node: z.string(), app: z.string(), adapter: z.string().optional() }),
  /** v2 run details; absent in reports written by earlier versions. */
  v2: z
    .object({
      strategy: z.string(),
      viewports: z.array(z.string()),
      coverage: z.array(z.record(z.string(), z.unknown())),
      coverageTotals: z.record(z.string(), z.record(z.string(), z.number())),
      audits: z.object({ states: z.number(), axeRuns: z.number(), errors: z.array(z.string()), notes: z.array(z.string()) }),
      guards: z.object({ unchangedStop: z.boolean(), repeatRefusals: z.number(), unchangedStreakMax: z.number() }),
      suspicions: z.number(),
      mergedDuplicates: z.number(),
    })
    .optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  durationMs: z.number().optional(),
});
export type RunReport = z.infer<typeof RunReportSchema>;

export const RunEventSchema = z.object({
  runId: z.string(),
  type: z.enum(['status', 'phase', 'step', 'check', 'finding', 'usage', 'log']),
  at: z.string(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type RunEvent = z.infer<typeof RunEventSchema>;
