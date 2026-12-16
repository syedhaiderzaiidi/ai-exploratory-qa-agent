# Version 2.0: what changed and why

> **Provenance.** Commit hashes, tags and branch names in this document refer to the author's private development history, which is not part of this repository. They are kept as a record of what was frozen when; this repository starts from the final release state.

Branch `v2/development`, built on the post-freeze fix `67bbe17`. The frozen benchmark agent stays at tag
`ponto-benchmark-frozen` (`f8726bf`); its reports, scores and spending records are unchanged.

**Integrity.** Ponto Coffee is now a known regression application: its answer key was read during the
evaluation. Nothing in this branch names it, its products, routes or selectors, and nothing was tuned
to its 40 defects (`tests/unit/architecture.test.ts` fails the build if the agent's code mentions it).
Every v2 measurement below comes from the offline demo store or the generic lab pages in
`tests/support/v2-lab.ts`. No v2 result has been measured on Ponto; if one is, it must be labelled a
*retrospective regression result*, not a blind or independent one. Generalisation will be measured
later on an unfamiliar application.

## 1. Root causes (from the independent evaluation of the frozen agent)

Recorded results of the frozen agent: 14 of 40 defects found in full and 3 in part over two runs, with
15 missed and 8 blocked. Strict recall was 35% and precision 95%. The weighted score was 38.75% and the
duplicate rate 26%. Total spend was $6.88, of which $1.77 went on reinvestigation that found nothing new.
Prompt-only runs with a browser, from a published study, scored higher at lower cost. (Different model and
tooling, so the comparison is indicative.)

| # | Root cause | Evidence in the evaluation | v2 response |
|---|---|---|---|
| 1 | **"Accepted" meant "no recognised error".** Only ARIA alerts and known class names counted as refusals; a red banner without a role read as success, and a control stuck on "Sending…" counted as done. | The one false positive; two missed form defects | Outcome oracle that needs positive evidence either way and returns INCONCLUSIVE or PENDING otherwise (§2.1) |
| 2 | **The model could not say what it saw.** It could only run fixed checks or write a low-confidence note. It watched a quantity jump and a double add and reported neither. | Notes used 4 times in two runs | `suspect` action with required evidence, plus deterministic invariants after every action (§2.2) |
| 3 | **No before/after comparison.** Checks read page text, not field values, so truncation and lost input were invisible (one check had a blind spot that failed even on a correct page). | Several retention and quantity defects missed | Page-state capture and diff; field values, validity, counters and quantities (§2.1) |
| 4 | **No accessibility, layout or mobile pass.** Only horizontal overflow was measured. | 0 of 7 accessibility defects; no keyboard or 375 px pass | axe-core, a keyboard walk and a layout audit on every new page state, plus reserved mobile steps (§2.3) |
| 5 | **Budget spent on repeats and re-confirmation.** Identical checks were repeated (8 of 41 and 8 of 21), and the AI reinvestigator re-confirmed failures Playwright had already reproduced. | $1.77 (26%) for no new defect | Repeat refusal, an unchanged-page stop, and an expected-value gate before any AI reinvestigation (§2.5) |
| 6 | **Findings keyed by requirement wording, not behaviour.** | 26% duplicates | Failure signatures and merge (§2.6) |

**Why the simple prompt did better.** A plain prompt let the model report anything it noticed, in its own
words, while looking at the page. It also covered accessibility and mobile because its checklist told it
to. The framework turned every observation into one of a fixed set of checks. That raised precision but
dropped real observations that had no matching check. On top of that, a large part of the budget went on
repeats and re-confirmation. v2 keeps the deterministic verdicts, gives the model an evidence-backed
channel and adds free deterministic detectors. It also adds a `direct` strategy, a deliberately minimal
prompt, so the framework's value can be measured against a plain prompt under the same budget.

**Complexity removed or made optional.**
- AI reinvestigation of failures that Playwright already reproduced: gated off by default.
- Identical repeat checks on an unchanged page: refused.
- The `direct` strategy turns off heuristics, guidance, coverage and audits.

## 2. Changes

### 2.1 Outcome validation (`src/agent/oracles/`)
- `state.ts` captures one structured page state per observation:
  - messages with their kind (alert, status, dialog, field error, banner, text) and error or success styling
  - fields with value, default value, dirty flag, validity, `aria-invalid` and browser validation message
  - dialogs, busy indicators, counters, quantities and focus
- `diffStates` gives what appeared, disappeared and changed. Tone is judged from words first and styling second, with URLs and paths stripped so an address like `attacker.invalid` is not read as an error.
- `outcome.ts` answers "did the submission succeed?":
  - **Refusals:** new error-toned messages (announced or not), fields marked invalid, error dialogs.
  - **Acceptance:** success messages, the expected text, leaving a form that is then gone, or the page applying the typed value.
  - **Contradictions** become INCONCLUSIVE.
  - **A busy control with no result** is PENDING.
  - **Nothing either way** is INCONCLUSIVE; it never passes.
- `money.ts` parses amounts to exact minor units (no floating point) and checks line, subtotal, delivery, tax, discount and total relations and cross-page totals.
- `validator.ts`:
  - `submission_*` checks use the oracle.
  - New checks: `quantity_changed_by`, `field_retains_value`, `action_had_effect`, `no_layout_issues`, `accessibility_scan`.
  - Each result carries a validation strength.
  - Reproduction alone no longer confirms anything: a *weak* failure stays *suspected* even when it recurs.

### 2.2 Exploratory intelligence (`oracles/invariants.ts`, `intel.ts`)
After every browser action the invariant engine asks generic questions:
- Did anything perceivable happen?
- Did the quantity move by one step in the direction the control's words promise?
- Did header counters follow the lines?
- Do amounts add up?
- Was typed input cut short or lost by an unrelated control?
- Did a spinner stop?
- Did a double click act twice?
- Is the page consistent with the previous one?

Each suspicion carries a signature and evidence and is reported once. A suspicion that recurs in the
fresh-session replay with strong evidence becomes a confirmed defect; the rest stay suspected. The model's
`suspect` action requires category, expected, actual and basis (explicit requirement or inferred
expectation), and an inferred preference is never reported as a confirmed defect.

### 2.3 Accessibility, visual and mobile (`src/agent/audit/`)
- **`a11y.ts`:** runs axe-core (WCAG 2.0–2.2 A/AA tags) once per page state and viewport. It also flags placeholder-only labels and refusals a screen reader would not announce. Results are deduplicated and never presented as a compliance claim.
- **`keyboard.ts`:**
  - walks focus with Tab and reports focus that is not visible or controls it never reaches
  - checks that focus moves into an open dialog
- **`layout.ts`:**
  - Layer 1, deterministic:
    - horizontal overflow
    - clipped text
    - overlapping or covered controls
    - broken or duplicated images and missing alt text
    - contrast, computed from rendered colours
    - WCAG 2.5.8 target size with its spacing exception
    - controls visible on desktop but hidden on a phone
  - Visually-hidden text is ignored.
- **`vision.ts`:** Layer 2 (AI vision on selected regions) is an interface with a disabled default and a mock. It made no live calls during development, and its subjective findings can only be usability concerns.
- **`strategy/viewports.ts`:**
  - configurable viewports (desktop, tablet, mobile) with a reserved share of the step budget per extra viewport
  - coverage is recorded per viewport, so mobile is never marked covered from desktop work

### 2.4 Heuristics and coverage (`src/agent/strategy/`)
- `heuristics.ts`:
  - 26 charters (boundary, equivalence, decision table, state transition, error guessing, data retention, navigation, accessibility, responsive, visual and others), selected by page features and remaining budget
  - the automatic ones are run by the deterministic detectors, so the model is not asked to do them
- `coverage.ts` tracks visited, interacted, partially validated, fully validated, failed, blocked, inconclusive and untested, per requirement and viewport:
  - **Fully validated** needs strong evidence, at least two input variations and, for a workflow, a completed path.
  - **One weak pass** gives *partially validated* at best.
  - **Steps are reserved** for critical untested areas.

### 2.5 Feedback loop and cost (`src/agent/hybrid/`, `providers/anthropic.ts`)
- `gateFor` decides before any AI reinvestigation:
  - **Already reproduced by Playwright:** confirmed without AI.
  - **Untested by the AI but passed by Playwright:** no AI.
  - **Untested by the AI and failed by Playwright:** AI only to reach the state; never to re-confirm.
- Investigations have a token limit and stop early when the page stops changing.
- Reports separate incremental discoveries from re-confirmations and give their spend (`HybridReport.incremental`).
- The live provider puts tools, system prompt and run context in a cached prefix (`cache_control`), sends a compact observation (empty fields dropped, long strings capped) and marks an unchanged observation.
- Usage is recorded per phase, including cache reads and writes. Details in [COST-OPTIMIZATION.md](COST-OPTIMIZATION.md).

### 2.6 Reporting (`dedupe.ts`, `reporting.ts`)
- Findings merge by failure signature (check or rule, page path, element and normalised expectation). The strongest classification wins, and occurrences and merged ids are kept.
- New fields: discovered by, validation method, explicit or inferred expectation, evidence quality, viewport(s), business impact.
- Classes: confirmed defect, suspected defect, accessibility violation, usability concern, automation failure, environment issue, blocked test, observation, inconclusive.
- The Markdown report gains a coverage-and-audits section with a per-phase token and cost table.

### 2.7 Comparative modes (`scripts/compare-modes.ts`)
Five modes under equal steps and budget:
- `direct` (minimal prompt)
- `structured` (v2 default)
- `deterministic` (Playwright verification only)
- `hybrid` (both, no AI reinvestigation)
- `hybrid+reinvestigation`

Offline it uses the rule-based harness at $0. A live run needs the existing live gates and an explicit budget.

## 3. Found by the offline fixtures

The faulty and correct lab pages exposed flaws in the first v2 draft, which were then fixed:

| Flaw | Fix |
|---|---|
| A control's quantity was matched to the wrong line | Match by the control's accessible name, then by the only line that changed |
| A value cut short on blur went unreported (only "emptied" was checked) | `truncated` invariant on any field the last action did not type into |
| A refused action did not count towards the no-progress stop | Refusals count as unchanged steps |
| The viewport switch fired on every step of a mobile slice | Switch once, when the slice begins |
| Layout rules duplicated axe-core's target-size, contrast and alt-text results | Dropped when axe ran on the same state |
| The demo store's out-of-range quantity was **inconclusive** (the harness had found it before) | The page applying the typed value is acceptance evidence |
| An uncaught exception was rated weak evidence, so it stayed suspected | A captured console error is moderate evidence; a clean log stays weak |
| A control was "hidden on mobile" when the 375 px visit showed other contents at the same address | Report only a control present but hidden, or absent while the page otherwise has the same controls |
| A weak `text_visible` pass counted as a second input variation | Only moderate or strong passes count towards variation and paths |

Earlier calibration on the clean demo store removed false positives:
- an address read as an error word
- a refusal phrased "Enter a valid …"
- counters compared while typed quantities were still unapplied, or with unreadable quantity fields
- "no response" after edits were committed
- a search box emptied by following a link
- target size on spaced navigation links
- clipped text in screen-reader-only headers
- axe failing because the popup guard closed its page (now `setLegacyMode`)

## 4. Measured offline results

All offline, $0, same machine. Each configuration was run once.

**Regression tests against the frozen code.** The new test files were copied unchanged into a worktree of
`67bbe17`:

| Test file | Frozen `67bbe17` | v2 |
|---|---|---|
| `tests/integration/v2-outcome.test.ts` (v1-compatible APIs) | 2 of 4 pass: both faulty pages judged **pass** | 4 of 4 |
| `tests/integration/v2-lab.test.ts` (v2 capabilities) | 0 of 9 pass (most fail because the frozen code lacks the checks and report fields) | 9 of 9 |

**Demo store, rule-based harness** (`npm run bench -- --quick --repeats 1`, 120 actions):

| Configuration | Frozen `67bbe17` | v2 |
|---|---|---|
| clean: confirmed false positives | 0 | 0 |
| combined: seeded defects found | 7 of 7, 0 FP | 7 of 7, 0 FP |
| duration clean / combined | 18.7 s / 157.8 s | 20.0 s / 160.1 s |
| additional v2 output on the clean store | — | 1 accessibility violation (WCAG 2.5.3: aria-label "Add X to cart" vs visible "Add to cart"; real) and 4 touch-target usability concerns at 375 px (44 px advisory) |

**Request size** for 79 decisions on the combined store (`scripts/measure-requests.ts`, fake client, no
network). See [COST-OPTIMIZATION.md](COST-OPTIMIZATION.md).

| | Frozen | v2 |
|---|---|---|
| characters sent per run | 755,268 (all at full price) | 305,201 fresh + 674,186 cacheable |
| input-cost equivalent (cache reads at 0.05×, one cache write at 1.25×) | 755,268 | ≈ 349,000 (**about 54% less**) |

**Reinvestigation.** With the gate on, a failure already reproduced by Playwright is settled with 0 AI
calls (`tests/integration/hybrid.test.ts`, "v2 expected-value gate"); the frozen code spent one AI
investigation on it. Whether this would have saved the $1.77 in the evaluation is not measured.

**Five-mode comparison** (`npm run compare:modes -- --steps 80`, rule-based harness, equal 80 steps, $0).
`direct` and `structured` share one rule-based decision policy, so their difference is orchestration only;
this says nothing yet about model behaviour.

| Mode | Clean: confirmed / suspected | Combined: seeded found | Combined: confirmed / suspected | A11y / usability (combined) | Time (combined) |
|---|---|---|---|---|---|
| direct | 0 / 0 | 6 of 7 | 6 / 0 | 0 / 0 | 144.9 s |
| structured | 0 / 0 | 6 of 7 | 6 / 0 | 1 / 7 | 142.0 s |
| deterministic (Playwright only) | 0 / 0 | 7 of 7 | 8 / 0 | — | 109.5 s |
| hybrid | 0 / 0 | 7 of 7 | 9 / 0 | — | 276.1 s |
| hybrid + reinvestigation | 0 / 0 | 7 of 7 | 9 / 0 | — | 281.5 s |

The single-session runner modes miss one seeded defect at 80 steps (they find 7 of 7 at the benchmark's
120). Before the two oracle fixes in §3, the same comparison gave 4 of 7 for both runner modes.

## 5. What has not been measured

- No live model run was made with v2 (budget rule: no paid calls), so v2's effect on live recall,
  precision and cost is unknown.
- Nothing has been measured on an application the authors did not build.
- See [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md).
