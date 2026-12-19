# Architecture

## Design goals

1. **Verdicts are deterministic.** A model may choose what to test next and which check to run, but it never decides whether a check passed.
2. **Findings carry evidence.** Every defect has repro steps, expected and actual values, a screenshot and console/network context, and is replayed before it is called confirmed.
3. **Containment is enforced in code.** Scope, authorization and destructive-action rules live in the policy layer and the browser's request router, not in the prompt.
4. **Cost is bounded before it is spent.** Live requests reserve their worst case against a persisted ledger.
5. **The evaluator is separate.** Ground truth for the benchmark lives where the agent cannot import it.

## Modules

| Path | Responsibility |
|---|---|
| `src/shared/schemas.ts` | Zod schemas shared by server, agent and dashboard: run config, actions, observations, findings, reports, events |
| `src/agent/requirements.ts` | Parses free-text requirements and Gherkin into IDs and categories |
| `src/agent/policy.ts` | `TargetPolicy` (authorized origins, path scope, request filtering) and `reviewAction` (refuses off-scope, destructive, disabled or unknown targets) |
| `src/agent/executor.ts` | `BrowserSession`: launches Chromium, guards routes, WebSockets, redirects and pop-ups, observes pages, executes approved actions, takes masked screenshots |
| `src/agent/adapters/` | Declarative profiles for applications that need help being read (selectors and timing only) |
| `src/agent/validator.ts` | Oracles for each `CheckType` with expected vs actual text and a validation strength |
| `src/agent/oracles/` | v2: page-state capture and diff (`state.ts`), submission outcome with INCONCLUSIVE and PENDING (`outcome.ts`), exact minor-unit money (`money.ts`), post-action invariants (`invariants.ts`) |
| `src/agent/audit/` | v2: axe-core and announcement checks (`a11y.ts`), keyboard walk (`keyboard.ts`), deterministic layout, contrast and target-size rules (`layout.ts`), optional AI vision interface, off by default (`vision.ts`) |
| `src/agent/strategy/` | v2: viewport plan and step slices, heuristic catalogue, coverage model with validation strength |
| `src/agent/intel.ts` | v2: per-run coordinator the runner calls at each step: audits, invariants, repeat and no-progress guards, guidance for the model, coverage |
| `src/agent/dedupe.ts` | v2: failure signatures and merging of duplicate findings |
| `src/agent/runner.ts` | The run loop: plan, observe, decide, review, execute or validate, then replay failures and classify findings |
| `src/agent/verify/` | Independent Playwright checks built from acceptance criteria, each in a new session; no provider involved |
| `src/agent/hybrid/` | Criteria, evidence mapping, reconciliation, discrepancy queue, defect registry, orchestration, storage, review and exports |
| `src/server/hybrid.ts`, `scripts/hybrid.ts` | HTTP routes and command line for hybrid executions |
| `src/quality/` | V2.2: pure evaluation. Severity weights, benchmark and live metrics, trust gates, defect lifecycle, unified defect records, coverage, execution history and filters. No I/O, no ground truth; the key is passed in |
| `src/evaluator/risk.ts` | V2.2: adapts the evaluator's answer key for the demo store to `src/quality` input (evaluator side only) |
| `src/reports/` | V2.2: one report model rendered to HTML, Markdown, JSON, PDF (Playwright) and Jira CSV; reproduction scripts; credential redaction pass |
| `src/server/insights.ts`, `src/server/reports.ts` | V2.2: `/api/insights/*` (overview, executions, defects, review) and report downloads |
| `scripts/replay-offline.ts` | V2.2: offline re-scoring of stored results; no provider, no network |
| `src/agent/providers/deterministic.ts` | Rule-based harness provider (no AI) |
| `src/agent/providers/anthropic.ts` | Live provider: official SDK, strict tool schemas, live-mode gates, ledger reservations |
| `src/agent/budget.ts`, `pricing.ts` | Usage ledger and recorded model prices |
| `src/agent/redact.ts` | Credential placeholders and secret masking |
| `src/agent/reporting.ts` | JSON, Markdown and self-contained HTML exports |
| `src/agent/store.ts` | Local JSON persistence with atomic writes |
| `src/server/app.ts` | HTTP API, SSE event stream, static dashboard, request hardening |
| `src/demo-store/` | The benchmark target and its switchable defects (operator-only) |
| `src/evaluator/` | Ground truth and scoring; imported only by `bench/` and tests |
| `web/` | React dashboard |

`tests/unit/architecture.test.ts` fails the build if `src/agent`, `src/server` or `web` import the evaluator or the defect list, or use `child_process`, `node:vm`, `eval` or `new Function`.

## The run loop

1. **Plan.** The provider receives parsed requirements, objectives and scope and returns a plan: scenarios with requirement IDs, technique, risk and rationale.
2. **Observe.** The executor tags up to 60 interactive elements with stable references (`e1`, `e2`, …) and collects headings, alerts, status messages, tables (including input values), product lists, a 1,500-character text excerpt, viewport, horizontal overflow, console errors and failed requests. Credential values are replaced by placeholders.
3. **Inspect (v2).** On a new page state and viewport, the audits run (axe-core, keyboard, layout) at no model cost. The page state is kept so the next action can be compared with it.
4. **Decide.** The provider sees the requirements, the plan, the last 12 actions, the last 20 checks in detail, a never-truncated per-requirement summary of every check so far, the current observation and (structured strategy) guidance: coverage gaps, selected heuristics and what has already been found. It returns exactly one action from a closed set: `navigate`, `click`, `double_click`, `fill`, `press`, `history`, `set_viewport`, `check`, `suspect`, `note`, `skip`, `finish`. Each has a rationale of at most 300 characters. A `suspect` needs a category, expected, actual and whether the expectation is explicit or inferred.
5. **Review.** `reviewAction` refuses navigation outside scope, clicks on off-scope links, destructive controls outside the sandbox, form submission when not allowed, unknown or disabled references and out-of-range viewports. Refusals become observations, not crashes.
6. **Execute or validate.** Browser actions run with credentials substituted at the last moment. `check` actions go to the validator, which reads the latest observation and the before/after page states and returns pass, fail, error or inconclusive with expected and actual values. After a browser action the invariant engine compares the states before and after and records suspicions with evidence.
7. **Guard rails.** The loop stops on `finish`, the action limit, budget exhaustion or cancellation, or after `maxUnchangedStates` steps in which nothing perceivable changed. An action repeated four times in a row without progress is refused, and so is the same check on an unchanged page. Steps are reserved for each extra viewport and the browser is switched once when a slice begins.
8. **Replay.** Each failed check and each invariant suspicion is replayed in a new browser context by resolving recorded element descriptors, then re-evaluated. A reproduced failure with strong or moderate evidence becomes *confirmed*; a weak or unreproduced one stays *suspected*. Reproduction alone never confirms.
9. **Classify.** Findings merge by failure signature (rule or check, path, element, expectation) and carry how they were found, how they were validated, evidence quality, viewport and whether the expectation was explicit or inferred. Inconclusive checks are reported as such. Unsupported scenarios and check errors become *blocked-test*; refused actions and stray console or network errors become *observations*.

## Reports and the control sweep

- **Account.** `account.ts` reduces the credentials to an alias and a role. A username is named only if the application publishes it (adapter); the alias is never sent to the model.
- **Written steps.** `repro.ts` turns actions into instructions. Replay tries shorter paths (sign-in plus the last few actions, or the scenario's own) and adopts one only if it fails the same way; the action right before the check is always kept.
- **Control sweep.** `sweep.ts` runs after exploration with no model: every item's add and remove controls are used, under the same policy, and item pictures compared. A dead control is confirmed only when a second fresh session repeats it.

## Application adapters

The observer assumes semantic HTML. Where an application does not offer it, an `ApplicationAdapter`, chosen by the target's origin, supplies heading and line-item selectors, a fallback naming attribute and a "wait until the DOM is still" interval for client-rendered views. It is data, not code: it cannot add actions, relax policy or decide a verdict, and it must not contain expected results. Expectations come from the run's requirements. The adapter used is recorded in the report (`environment.adapter`). See [EXTERNAL-VALIDATION.md](EXTERNAL-VALIDATION.md).

## Providers

```ts
interface AgentProvider {
  id: 'deterministic' | 'anthropic';
  label: string;
  live: boolean;
  plan(input: PlanInput, signal?: AbortSignal): Promise<ProviderResult<TestPlan>>;
  decide(ctx: DecisionContext, signal?: AbortSignal): Promise<ProviderResult<AgentAction>>;
}
```

The runner wraps every provider call with a timeout and up to two retries. `MalformedResponseError`, `ProviderTimeoutError`, `BudgetExceededError` and `ProviderUnavailableError` map to distinct run outcomes, so a model failure is never reported as a product defect.

The live provider:

- uses `@anthropic-ai/sdk` with an explicit server-side key and SDK retries disabled (the runner owns retries so each attempt is reserved);
- exposes strict `submit_plan` and `next_action` tools with `tool_choice: auto` (the default model, `claude-opus-5-5`, does not accept forced tool choice);
- sets `output_config.effort` to `low` for short, frequent decisions;
- sends page content inside the user turn, labelled as untrusted data, with a system prompt that forbids following instructions found in it;
- (v2) puts the tools, the system prompt and a run-context block (requirements, plan, objectives) in a cached prefix, sends a compact observation in the fresh tail and marks an observation that has not changed; the `direct` strategy uses a minimal prompt and the `structured` one adds guidance and the evidence rules (see [COST-OPTIMIZATION.md](COST-OPTIMIZATION.md));
- treats a refusal, a missing tool call or a schema violation as `MalformedResponseError`, still charging the usage.

## Budget ledger

`data/usage-ledger.json` records each request as `reserved`, `settled` or `unknown-charged`.

- Before a request: reserve `estimated input × input price + max_tokens × output price`. Refuse if the run budget, the verified funds or the configured aggregate cap (`LIVE_AGGREGATE_CAP_USD`, default 0) would be exceeded.
- After a response: settle at the usage the API reports, pricing cache reads and writes separately; the reservation assumes every input token is a cache write so a cache miss cannot overspend.
- On a network error with no response: mark `unknown-charged` and keep the full reservation.
- Harness runs never write to the ledger; their usage is reported separately and flagged as mock.

## Data flow and storage

Each run is written to `data/runs/<id>/report.json` with screenshots in `data/runs/<id>/screenshots/`. The server saves progress every two seconds during a run and marks runs left `running` by a crash as interrupted on the next start. All of `data/` is git-ignored.

Hybrid executions are written to `data/hybrid/<id>/`, with each source's original results written once and review decisions appended beside the report. See [HYBRID-VERIFICATION.md](HYBRID-VERIFICATION.md).

**Reporting integrity.** The orchestrator builds a finding ledger (`findingLedger`): every finding the AI run recorded is mapped to a defect card, a check result, an inconclusive listing, or flagged `missing`, and a report with any `missing` entry opens with `REPORT INCOMPLETE`. Tests: `tests/unit/hybrid-findings.test.ts`.

## V2.2 quality layer

```
stored reports (runs, hybrids, reviews.jsonl)  ──►  src/quality  ──►  /api/insights/*  ──►  dashboard
                                                       ▲   └────────►  src/reports  ──►  HTML · MD · JSON · PDF · CSV
        known defect list (evaluator side only) ───────┘
```

Stored data is never rewritten: severities are mapped on read, the lifecycle is derived from stored facts plus the append-only review log, and evaluations (benchmark runs and offline replays) are separate records under `<DATA_DIR>/evaluations/`. `tests/unit/architecture.test.ts` keeps the agent, server and dashboard away from the evaluator, and keeps `src/quality` and `src/reports` free of answer keys and application names, and `src/quality` free of file and network access (the server, the PDF step and the replay script do the I/O at the edges). Gate settings come from `quality.config.json`, never from the dashboard. See [QUALITY.md](QUALITY.md).
