# Hybrid verification

An AI explores the application on its own, Playwright checks verify it on their own, and a reconciliation step compares the two. Disagreements get one bounded second look. Nothing waits for a person: what cannot be settled is flagged and reviewed afterwards.

> **What has and has not been validated.** The workflow, the decision matrix and the limits are covered by automated tests with **mocked** AI responses, and the deterministic checks by tests against offline fixtures and the demo store. **No live (paid) AI reinvestigation has been run.** Nothing here shows how well a real model investigates a discrepancy or what it costs.

## Architecture

```mermaid
flowchart TD
  R[Requirements] --> C[Acceptance criteria<br/>from the wording only]
  R --> A[1. AI exploration<br/>sees no verification result]
  R --> V[2. Playwright checks<br/>see nothing the AI did]
  A -->|ai-results.json, written once| M[3. Reconciliation]
  V -->|deterministic-results.json, written once| M
  C --> M
  M -->|disagreements only| Q[4. Discrepancy queue]
  Q -->|free rerun, then bounded AI attempts| M2[Verdicts]
  M2 --> D[Defect registry, coverage,<br/>metrics, regression candidates]
  M --> D
  D --> E[Dashboard and Markdown / HTML / JSON]
  E --> H[Human review, after the run<br/>appended beside the original]
```

| Module | Responsibility |
|---|---|
| `src/shared/hybrid.ts` | Schemas: criteria, comparable results, comparisons, investigations, defects, limits, reviews |
| `src/agent/hybrid/criteria.ts` | Splits requirements into acceptance criteria |
| `src/agent/hybrid/evidence.ts` | Reads a saved run into comparable results (never writes to it) |
| `src/agent/verify/` | Independent checks, each in a new browser session, through the same safety policy as the agent |
| `src/agent/hybrid/reconcile.ts` | Decision matrix, assertion weaknesses, coverage |
| `src/agent/hybrid/investigate.ts` | Discrepancy queue and its limits |
| `src/agent/hybrid/registry.ts` | Unified defects, metrics, regression candidates |
| `src/agent/hybrid/orchestrator.ts` | The unattended execution |
| `src/agent/hybrid/store.ts`, `review.ts`, `report.ts` | Storage, later review decisions, exports |

The core is generic. Anything application-specific stays in an [adapter](src/agent/adapters/) that says how to read a site, not what it should do.

## Data flow

Each execution is written to `data/hybrid/<id>/`:

| File | Contents |
|---|---|
| `ai-results.json`, `deterministic-results.json` | Original findings of each source. Written once; a second write fails |
| `report.json` | The execution: comparisons, investigations, defects, coverage, phases, metrics, and a SHA-256 of each source run |
| `reviews.jsonl` | Later human decisions, appended. The report is never edited |
| `screenshots/` | Evidence from verification |

Source runs under `data/runs/` are only read. An investigation of an earlier execution produces a new one that points to its parent.

## Execution modes

| Mode | What runs | Can consume API credit |
|---|---|---|
| Deterministic verification only | Playwright checks | No |
| AI exploratory testing only | Exploration | Yes, with a live model |
| Hybrid exploration and verification | Exploration, checks, reconciliation, investigation | Yes, with a live model |
| Targeted discrepancy investigation | Open disagreements of an earlier execution | Yes, with a live model |
| Historical reconciliation | Comparison of saved runs; no browser | No |

**Dashboard:** `npm run build && npm start`, open the *Hybrid verification* tab, choose a mode and start.

**Command line** (test credentials come from `TEST_USERNAME` and `TEST_PASSWORD`):

```bash
npm run hybrid -- verify      --target http://127.0.0.1:4310/ --requirements docs/demo-store-requirements.md
npm run hybrid -- reconcile   --ai <runId> --deterministic <runId>
npm run hybrid -- investigate --parent <executionId> --target <url> --requirements <file>
npm run hybrid -- explore     --target <url> --requirements <file>
npm run hybrid -- hybrid      --target <url> --requirements <file> --provider anthropic --budget 2
```

Only the last form, or choosing the Claude provider in the dashboard, can spend money. Without `--provider anthropic` the explorer is the rule-based harness, which is labelled as not AI, and discrepancies are flagged without an AI attempt.

## Independent verification

Checks are generated from the criteria and assert a change of state, a value or a refusal. Seeing a control proves nothing.

| Criterion | What is asserted |
|---|---|
| Sign-in, bad and missing credentials, sign-out | The page opens or is refused with a message; protected page after sign-out asks again |
| Listing, sorting, item details, item pictures | Every item complete; order actually changes; same name, price and picture on the item page; distinct pictures |
| Add and remove, from the list, item page and cart | The state changes **and** that item, and only that item, enters or leaves the cart |
| Persistence, subtotals, total, quantity limits | Same items after moving and reloading; arithmetic; limits refused with a message |
| Required fields, email format, valid details, order | Each missing field refused; values retained; confirmation shown and cart emptied |
| Search, console, small screen | Matching results or an empty message; no errors; no horizontal scrolling |

A failing check is run again from scratch. If it does not repeat, the result is *inconclusive*, not a failure. A path the application does not offer is reported as blocked or omitted, never passed. A criterion without a check is reported as not verified.

## Reconciliation decision matrix

A comparison is one criterion under one variant, input case and interaction path. Results are compared only when account, role, environment and application version match and the evidence is not older than the configured limit (30 days).

| AI | Playwright | Category | Investigated |
|---|---|---|---|
| pass | pass | verified pass, or **partial pass** when either assertion is weak or items are missing | no |
| fail | fail, same behaviour and items | matching failure (one defect, both sources) | no |
| fail | fail, different | different failures (two findings) | no |
| pass | fail | potential false negative | yes |
| fail | pass | potential false positive, intermittent, automation fault or coverage mismatch | yes |
| untested | fail | missed by the AI | yes |
| untested | pass | deterministic coverage only; no AI coverage claimed | no |
| tested | untested | AI only; verification gap | no |
| blocked or inconclusive on either side | | unresolved, with reasons | when the other side failed, or the AI passed what Playwright could not check |
| not comparable | | non-equivalent, with the reason | no |

When no AI explored at all, as in verification-only mode, nothing is called missed by it and nothing is queued. A later investigation of such an execution looks at its failures.

Neither source is assumed to be right, and an unresolved or disputed comparison is never counted as a pass.

## Targeted investigation

For each queued discrepancy:

1. The deterministic check is run again, free. A different result means **intermittent**.
2. **Expected-value gate (v2, on by default).** Before any paid call, `gateFor` asks whether AI could add anything:

   | Situation | Decision |
   |---|---|
   | Playwright failed and its free rerun failed again | **confirmed without AI**: the failure is already reproduced; AI is never used to re-confirm it |
   | AI did not test it and Playwright passed it | no AI: nothing to resolve |
   | AI did not test it and Playwright failed it with no rerun | AI, only to reach the state |
   | anything else (AI and Playwright disagree) | AI |

   The decision and its reason are stored on the investigation (`gate`). With `limits.gate: false` the v1 behaviour returns.
3. If AI is approved, it receives only this discrepancy: the requirement and criterion, both observations, the recent steps, the account alias and preconditions, and up to two masked screenshots. It gets no other findings.
4. Its verdict is combined with the check:

| Playwright | AI reinvestigation | Outcome |
|---|---|---|
| fail | fail | confirmed |
| fail | pass | unresolved; **the repeatable failure stays visible** |
| pass | pass (after an AI failure) | suspected false positive |
| pass | fail | unresolved |
| blocked | agrees with the first AI verdict | automation failure |

Investigations never add to the queue they are working through.

**Example (mocked AI, from [`tests/integration/hybrid.test.ts`](tests/integration/hybrid.test.ts)).** The demo store is seeded so the cart total drops a line. The scripted explorer adds one item, checks the total and passes. The Playwright check adds several items and fails, twice. The comparison is a *potential false negative*. With the gate off (v1 behaviour), the scripted reinvestigation adds two items and its total check fails, so the defect becomes *confirmed by reinvestigation*. With the gate on (v2 default), the reproduced failure is *confirmed* without calling the investigator: 0 AI runs, $0, recorded as settled by the gate. Either way it is credited to verification, not to the AI's independent findings.

**Nothing recorded is left out.** Every problem the exploration recorded appears in the report: as a check result, or as its own entry with the title, expectation and severity the run gave it. Accessibility and usability findings have their own sections and are not counted as suspected defects. `findingLedger` follows each finding to its entry, and the report's opening lines give the totals. If a finding is ever lost, the report starts with `REPORT INCOMPLETE` and names it.

**Incremental value (v2).** Each hybrid report has `incremental`: AI runs, spend, tokens, **new discoveries** (findings the reinvestigation produced that nothing else had), re-confirmations, and decisions settled by the gate. An investigation also stops when its token limit is reached or the page stops changing.

### Safeguards

| Limit | Default |
|---|---|
| Investigations per execution | 12 |
| AI attempts per discrepancy | 2 |
| Actions per discrepancy | 25 |
| API spend per investigation | $0.50 |
| Tokens per investigation (v2) | 250,000 |
| Expected-value gate (v2) | on |
| Total API spend | the execution budget, inside the configured aggregate cap |
| Duration | 30 minutes |
| Budget share held back from exploration | 30% |

Duplicate comparisons are queued once, and cancelling is possible at any time. When money, time or attempts run out, paid work stops, remaining discrepancies are flagged, and the final report is written. A failing phase does not stop the next one.

## Coverage methodology

Each criterion is *not tested, partially tested, passed, failed, blocked* or *inconclusive*, reported separately for the AI, for Playwright, and combined. *Attempted* counts criteria either source touched. *Independently verified* needs both sources to pass it fully, or to agree on a failure, with no open dispute. Repeating a check adds nothing.

A pass is downgraded to partial when the assertion is weak: only visibility, only navigation, an unrelated assertion, one item when all are in scope, one path when several exist, or missing variants or input cases.

Precision, recall and F1 are calculated only when independent ground truth is supplied, and only over the AI's own discoveries. Savings from investigating instead of re-exploring are labelled *projected*; none has been observed.

## API cost management

- Deterministic verification, historical reconciliation and regression tests cost nothing.
- Every live request is reserved in the existing usage ledger before it is sent; screenshots are included in the estimate.
- Reinvestigation reuses the run loop with a fixed plan, so planning costs nothing.
- (v2) Playwright-reproduced failures are settled by the gate at no cost; spend on reinvestigation is reported apart from exploration together with the new discoveries it bought. See [COST-OPTIMIZATION.md](COST-OPTIMIZATION.md).

**Estimate for a future live hybrid run (projection, not a measurement).** The two live SauceDemo explorations cost $1.52 (54 actions) and $1.99 (68 actions) with Claude Opus 5.5 at low effort, about $0.028 an action. At that rate an investigation of 6 to 15 actions would cost roughly $0.20 to $0.45. A hybrid run on a similar application would then be about **$2 to $3.50 per account**, with the upper end reached when several discrepancies need two attempts. A budget below roughly $3 may stop exploration early, because 30% is held back for investigation.

## Human review

Review happens after execution, in the dashboard or through `POST /api/hybrid/<id>/review`:

- Confirm, reject or reclassify a finding, or start a targeted investigation of it.
- Approve or reject a regression candidate.

Decisions are stored beside the original report and appear in exports. They do not rewrite metrics or original records.

### Regression tests

Confirmed defects and strong unverified AI scenarios become candidates with requirement, preconditions, data, steps, expected result, evidence and priority. After approval, *Create Playwright test* writes `tests/regression/<id>.spec.ts`. It is not committed or added to any suite for you.

```bash
TARGET_URL=https://app.example TEST_USERNAME=... TEST_PASSWORD=... npm run test:regression
```

The generated test runs the same check without any model. It contains no password. An offline test shows that one generated test fails while its defect is present and passes once it is fixed. Candidates that rest only on AI observations have no automated check and must be written by hand.

## Historical SauceDemo comparison

The preserved SauceDemo reports were reconciled offline (no browser, no model, $0). For each account the original live run is the AI source, and the copy re-verified earlier without AI supplies the model-free control sweep. The replayed checks in that copy are excluded: replaying the AI's own decisions is not independent discovery. The original report files were hashed before and after and did not change.

```bash
npm run hybrid -- reconcile --ai a5385e69-647f-4084-a0dd-069d34d41cdc --deterministic cc034bb5-bd9e-42f0-805b-80444f8b5429
npm run hybrid -- reconcile --ai d1e699e2-558d-433f-9d18-f4b34c8df01b --deterministic 2a0e4671-65da-4703-83da-18404dcf0b48
```

| | `standard_user` | `problem_user` |
|---|---|---|
| Comparisons | 21, all AI only | 21: 16 AI only, 3 missed by the AI, 2 unresolved |
| Confirmed defects | 1 (console error, AI) | 6 (4 AI, 2 verification) |
| Suspected findings | 0 | 2 |
| Independently verified criteria | 0 of 15 | 0 of 15 |

The three discrepancies the framework raised on `problem_user`, with no defect written into the engine:

- **Add to cart does nothing** for some products (listing page): missed by the AI.
- **Remove does nothing** on the product list: missed by the AI. It passed removal in the cart, but never tried this path.
- **Different products show the same picture:** missed by the AI. No requirement asks for distinct pictures, so it stays a suspected finding for a person.

Zero verified criteria is correct here: the old sweep recorded failures only, so nothing it did not report can count as a pass.

### Live checks on SauceDemo

The Playwright checks were then run against the live site for both published accounts (no AI, $0), and reconciled with the original AI runs.

| | `standard_user` | `problem_user` |
|---|---|---|
| Comparisons | 28 | 28 |
| Verified pass / partial pass | 17 / 3 | 8 / 2 |
| Matching failures | 1 | 6 |
| Checked by Playwright only | 7 | 6 |
| Missed by the AI | 0 | 3 (Add to cart, Remove, identical pictures) |
| Unresolved | 0 | 3 (two blocked by the rejected form, one by the wrong item page) |
| Confirmed defects | 1 (both sources) | 6 (4 both sources, 2 verification only) |
| Suspected findings | 0 | 2 |
| Independently verified criteria | 9 of 15 | 7 of 15 |

On `standard_user` the only failing check was the console error the AI had also reported, so verification raised no new alarm on the healthy account. The first live run on `problem_user` did show one misleading result: adding from an item page was reported as broken when the page belonged to a different item. That path is now reported as blocked, and the wrong page is reported once, by the item-details check.

The AI side is the original live runs. The checks were run later against the same site, which publishes no version number.

## Known limitations

- **Live reinvestigation is untested.** Only mocked responses have exercised it.
- **The gate trusts Playwright reproductions.** A wrong deterministic check that fails consistently is now confirmed without an AI second look.
- **The check catalogue is finite.** It covers sign-in, health and layout checks plus shop behaviour. Other criteria show as not verified, and defects outside the catalogue are not found by verification.
- **Criteria come from wording rules.** Unusual phrasing becomes an unverified *other* criterion.
- **Mapping AI checks to criteria is inferred** from the assertion and the action before it.
- **Older runs only record sweep failures.** Silence in them means not tested, so historical reconciliation cannot claim independent verification of passes.
- **Model notes have no oracle.** Repeats are grouped when they name the same screen element or use mostly the same words; the grouping is a heuristic.
- **Application version** is only as good as what you type in; otherwise it is unknown.
- **Generated tests reuse the verification engine and adapter**, not per-application page objects.
- One execution at a time. Starting the server while a command-line execution is running shows that execution as interrupted until it finishes.
