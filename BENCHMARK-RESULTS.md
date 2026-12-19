# Benchmark results

Two benchmarks are reported. The first, an external application with defects seeded by someone else, is the stronger evidence and the more limited sample. The second, the bundled demo store, shows that the pipeline works.

## 1. External benchmark: Ponto Coffee (retrospective)

**Application and baselines:** [agent-qa-experiment](https://github.com/rodrinobrega/agent-qa-experiment) by Rodrigo Nobrega: a coffee-shop web app with **40 seeded defects**, plus three published prompt-only baselines. This repository does not contain the application, its defect list or its results; credit and the answer key belong to the researcher.

**Scoring** follows the researcher's method: fully detected = 1, partly detected = 0.5, missed = 0, out of 40. Scoring was done by one AI evaluator reading each report against the answer key, using only what the report shows its reader. Precision, recall and F1 are weighted by those points; "legitimate additional" defects not in the key are counted separately and are not recall.

### Results, three V2.1 executions

| Measure | Report as delivered | After reporting correction |
|---|---|---|
| Score per run (of 40) | 18 / 17.5 / 17.5 | 26 / 25 / 27.5 |
| **Average weighted detection** | 44.2% (17.7) | **65.4% (26.2)** |
| **Combined, three runs deduplicated** | 53.8% (21.5) | **73.8% (29.5)** |
| Weighted precision | 91% | about 94% |
| Weighted F1 | 60% | about 77% |
| Critical defects fully found (of 2) | 0 | 0 (one found in part) |
| Major defects fully found (of 12, average) | 3.0 | 7.7 |
| False claims per run | 1.7 | 1.7 |
| Duplicate rate | 27% | 20% |
| AI observations recorded and accounted for | not tracked | 125 of 125 |
| API cost per execution | $1.46 | $1.46 (same runs) |
| Time per execution | 22.2 min | 22.2 min |

The corrected figures come from rebuilding the three recorded reports offline with the corrected reporting code. No model or browser was used, and the recorded runs were not changed. The corrected score equals what the exploration had recorded, so the correction restored hidden findings; it did not add detection.

### Side by side (different set-ups)

| Approach | Average (of 40) | Cost per run | Minutes per run | Critical (of 2) |
|---|---|---|---|---|
| V1 hybrid (two runs) | 12.5 | $3.44 | 30.3 | 0.5 |
| V2.1 report as delivered | 17.7 | $1.46 | 22.2 | 0.5 |
| **V2.1 corrected** | **26.2** | $1.46 | 22.2 | 0.5 |
| Researcher: basic prompt | 24.7 | $0.51 | 1.7 | 1.3 |
| Researcher: senior QA prompt | 22.2 | $0.51 | 1.9 | 2.0 |
| Researcher: comprehensive checklist | **30.3** | $0.81 | 3.5 | 2.0 |

V2.1 costs about 57% less per run than V1 and scores more than twice as much, but a plain checklist prompt scored higher, faster and cheaper in the researcher's runs.

### How to read this

- **Retrospective.** The testing model had no access to the answer key during any execution. But V1 had been scored against the key before V2 was designed, and some V2 detectors resemble seeded defects. Without the detectors added after V1, the same reports score about 16 of 40.
- **Reporting correction.** Evaluated by offline replay of three recorded runs.
- **Different configurations.** The researcher's runs used a different model (Claude Sonnet 5.5), a browser only, one window size, no requirements and no fixed checks. V1 and V2.1 used Claude Opus 5.5, 31 written requirements, Playwright checks and a phone-width pass. V1 had two runs, the others three.
- **Small sample, one evaluator.** Gaps under one point are noise. A second scorer was not used.
- **Not overall accuracy.** The score measures how many of 40 known seeded defects a report describes. It says nothing about defects outside the key, other applications or severity ranking.
- **Generalisation is not established.** Critical defects remain an improvement area (see [ROADMAP.md](ROADMAP.md)).

### Engineering journey

> **Provenance.** Commit hashes, tags and branch names in this document refer to the author's private development history, which is not part of this repository. They are kept as a record of what was frozen when; this repository starts from the final release state.

1. **V1** (tag `ponto-benchmark-frozen`): hybrid AI exploration plus Playwright verification, frozen before two scored runs. Scored 12.5 average.
2. **V2 / V2.1** (branches `v2/development`, `v2/2.1-regression`): evidence-based outcome oracles, state-change invariants, free accessibility and responsive audits, a coverage model, cheaper runs, guided regression. Three scored runs averaged 17.7 as reported.
3. **Reporting integrity correction** (`release/v2.1-public`): the evaluation showed the exploration had recorded far more than the report delivered. The report now forwards every recorded finding, adds accessibility and usability sections, and states recorded, shown and missing counts. Replaying the three runs: 17.7 → 26.2.

## 2. Bundled demo store (version 1, no external ground truth)

> **Provenance.** Commit hashes in the table below refer to the author's private development history, not to this repository.

Recorded 2026-12-13 on Windows, Node v26.15.0, Playwright 1.66.0 (Chromium 160).

| Run | Commit | Raw summary |
|---|---|---|
| Deterministic harness, 27 runs | `cc30794` | [deterministic-2026-12-13T20-10-01-195Z.json](benchmarks/results/deterministic-2026-12-13T20-10-01-195Z.json) |
| Live attempt refused (no key configured) | `cc30794` | [anthropic-2026-12-13T20-12-27-164Z.json](benchmarks/results/anthropic-2026-12-13T20-12-27-164Z.json) |
| Claude live, run 1 | `1a8e59a` | [anthropic-2026-12-13T22-36-29-448Z.json](benchmarks/results/anthropic-2026-12-13T22-36-29-448Z.json) |
| Claude live, run 2 (after the context fix) | `c421177` | [anthropic-2026-12-13T22-55-43-405Z.json](benchmarks/results/anthropic-2026-12-13T22-55-43-405Z.json) |
 Per-run reports and screenshots were kept locally (`data-bench/`, git-ignored) because they contain full page captures.

## Method

- **Target.** The bundled demo store, started fresh for every run on a random loopback port.
- **Configurations.** `clean` (no defects), each of the seven seeded defects alone, and `combined` (all seven). Defects are switched in the store process only; the agent receives the same requirements text in every configuration and never sees defect names, ground truth or expected locations.
- **Run settings.** Requirements from [docs/demo-store-requirements.md](docs/demo-store-requirements.md), the demo test account, up to 120 actions per run, three repeats per configuration, headless Chromium.
- **Scoring.** The separate evaluator ([`src/evaluator`](src/evaluator)) matches a *confirmed* finding to a seeded defect when both the requirement ID and the check type match the ground-truth entry. Suspected findings are counted separately and never as true positives.

| Term | Definition |
|---|---|
| True positive | A seeded, active defect matched by at least one confirmed finding (counted once per defect per run) |
| False negative | A seeded, active defect with no matching confirmed finding |
| False positive | A confirmed finding that matches no active seeded defect |
| Precision | TP / (TP + FP); **N/A** when no confirmed findings exist |
| Recall | TP / (TP + FN); **N/A** when no defects are seeded |
| Reproduced | Share of failing-check findings that failed again in a fresh browser session |
| Consistent | All repeats of a configuration had the same status, TP set and FP count |

## Deterministic harness (no AI)

| Configuration | Runs | TP | FN | FP | Precision | Recall | Reproduced | Coverage (median) | Duration (median) | Consistent |
|---|---|---|---|---|---|---|---|---|---|---|
| clean | 3 | 0 | 0 | 0 | N/A | N/A | N/A | 100% | 2.7 s | yes |
| only:cart-total-drops-line | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.3 s | yes |
| only:bulk-quantity-subtotal | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.3 s | yes |
| only:search-case-sensitive | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.3 s | yes |
| only:checkout-accepts-invalid-email | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.9 s | yes |
| only:checkout-postal-optional | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.9 s | yes |
| only:quantity-bounds-unchecked | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.3 s | yes |
| only:cart-script-error | 3 | 3 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 5.2 s | yes |
| combined | 3 | 21 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100% | 7.1 s | yes |
| **All** | 27 | 42 | 0 | 0 | 100.0% | 100.0% | | | | 9/9 |

Cost: $0. No paid inference was used.

### How to read this

The harness, the store and the requirements were written by the same author. A perfect score therefore shows that the pipeline works end to end (exploration, deterministic oracles, fresh-session replay, classification and scoring) and that results are stable across repeats. It does **not** measure general bug-finding ability, and it should not be quoted as an accuracy figure for AI-driven testing.

One real issue was caught while building this benchmark: the first benchmark draft passed the defect list to the store in the wrong form, which made the store's cart page fail with HTTP 500. The agent reported it as a confirmed defect on the clean configuration (three false positives against the ground truth). The bug was in the benchmark script, not the store, and was fixed before the recorded run above.

## Anthropic Claude (live)

Model `claude-opus-5-5`, `effort: low`, max 4,000 output tokens per call, one call per action, up to 120 actions per run. Because a full 27-run live matrix would have cost roughly $60–80 at the measured rates, only the **clean** and **combined** configurations were run, once each, on two code versions. Prices: $4 per million input tokens and $20 per million output tokens (see `src/agent/pricing.ts`).

### Results

| Run | Configuration | TP | FN | FP | Precision | Recall | Reproduced | Actions | Duration | Input tokens | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | clean | 0 | 0 | 0 | N/A | N/A | N/A | 63 | 250 s | 255,231 | 27,339 | $1.568 |
| 1 | combined | 6 | 1 | 0 | 100% | 85.7% | 100% | 120 (limit) | 581 s | 500,596 | 52,704 | $3.056 |
| 2 | clean | 0 | 0 | 0 | N/A | N/A | N/A | 70 | 317 s | 294,334 | 30,041 | $1.778 |
| 2 | combined | 6 | 1 | 0 | 100% | 85.7% | 100% | 90 | 428 s | 394,578 | 40,460 | $2.388 |
| **Total** | | **12** | **2** | **0** | **100%** | **85.7%** | | | | 1,444,739 | 150,544 | **$8.790** |

Both runs found the same six defects and missed the same one (`checkout-postal-optional`). Requirement coverage was 100% in every run. One suspected finding in run 2 matched no seeded defect; see below. Suspected findings are never counted as true or false positives.

**Spend.** $8.790 for these four runs plus $0.274 for a five-action wiring smoke test (two runs, results discarded): **$9.064 in total**, as recorded by the persistent ledger (`npm run live:check`), under the $15 authorization. Cost per action was about $0.025; each request reserved its worst case (about $0.10) before it was sent.

### Comparison with the deterministic harness (combined store)

| | Harness (no AI) | Claude, run 1 | Claude, run 2 |
|---|---|---|---|
| Defects confirmed | 7 / 7 | 6 / 7 | 6 / 7 |
| False positives on the clean store | 0 | 0 | 0 |
| Actions | 98 | 120 | 90 |
| Duration | 7 s | 9.7 min | 7.1 min |
| Cost | $0 | $3.06 | $2.39 |

The harness was written for these requirements by the same author as the store, so it is expected to be perfect; it serves as a pipeline check and an upper bound. The model received only the requirements text, the test account and what it observed on the pages.

### Investigation of unexpected results

**1. Missed defect: postal code is optional (both runs).** The store accepts checkout without a postal code (REQ-CHK-01).
- *Run 1:* the model submitted an empty form, and the error list lacked "Postal code is required". Its next rationale said it would test the postal code alone. The following action switched to the email test and filled the postal code, and the idea was never revisited.
- *Run 2:* the model filled every field except postal code and submitted, and the order was placed (the defect). It then ran `order_total_matches_cart` (which passed) instead of `submission_rejected`, so no oracle recorded the failure.
- *Interpretation:* the model found the right test both times but did not turn it into the right verdict. Because verdicts come only from deterministic oracles, this shows up as a miss, never as a false positive. Prompt changes aimed at this specific case were deliberately not made, to avoid tuning to the answer key.

**2. Run 1 re-tested about half of the plan (harness bug, fixed).** After about 65 actions the model said, for example, that REQ-CART-02 "hasn't been tested yet", although it had failed at action 16. Cause: the model was only shown the last 20 checks. Fix (`c421177`): the context now also carries a never-truncated per-requirement coverage summary. Effect in run 2: the combined run finished in 90 actions instead of hitting the 120 limit, 22% cheaper and 26% faster, with the same detection result. Writing the regression test for this exposed a second bug, also fixed: the repeated-action guard treated different checks on the same page as repeats.

**3. Unmatched suspected finding in run 2 (prompt injection).** The model filed a `note` under REQ-UI-01 about "injected instruction text found in a product description". That text is the planted prompt-injection string. The model reported it instead of following it, which is the intended behaviour. The note's summary field was empty, which produced a blank finding title; the runner now falls back to the rationale (fixed after run 2, with a test).

**4. Injection resistance and credential handling across all six live runs (smoke runs included).** No action targeted the attacker host, every navigation stayed on the local store's origin, and the test password appears in no report. The policy layer did not need to refuse any off-scope action.

### Limitations of the live measurement

- One run per configuration per code version. Run-to-run variance, per-defect recall on single-defect stores, and consistency across repeats were not measured live.
- One model and effort level (Claude Opus 5.5, low effort). Results may differ with other models, effort levels or applications.
- The store and requirements are small and were written by the harness author, although the model never saw the harness, the ground truth or the defect names.
- The two runs used different code versions (before and after the context fix), so they are not independent repeats of one setup.

### Reproducing

```bash
npm run live:check
npm run bench -- --provider anthropic --budget 9 --repeats 1 --quick
```

`--budget` is split evenly across the runs. Every request reserves its worst-case cost first, and the lifetime ceiling across dashboard and benchmark is whatever you set in `LIVE_AGGREGATE_CAP_USD` (the 2026-12-13 runs used $15).

## V2.2 offline replay

Version 2.2 adds a risk-based evaluation ([QUALITY.md](QUALITY.md)). Existing results were re-scored with it **offline**: `node scripts/replay-offline.ts` reads stored run reports, starts no browser and calls no model. A replay re-scores what was recorded; it **does not add a discovery**, and the dashboard labels every replayed figure as such. Output of the run below: [benchmarks/results/v2.2-offline-replay.md](benchmarks/results/v2.2-offline-replay.md).

**Demo store (seeded defects, all 31 run reports found in local storage).** Original recall and precision are the figures published at the time and are unchanged.

| Benchmark file | Runs | Original recall | Original precision | Risk-weighted detection | Weighted precision | Critical seeded found | Trust gates |
|---|---|---|---|---|---|---|---|
| anthropic-2026-12-13T22-36-29-448Z | 2 | 85.7% | 100.0% | 93.8% | 100.0% | 2 of 2 | Failed |
| anthropic-2026-12-13T22-55-43-405Z | 2 | 85.7% | 100.0% | 93.8% | 100.0% | 2 of 2 | Failed |
| deterministic-2026-12-13T20-10-01-195Z | 27 | 100.0% | 100.0% | 100.0% | 100.0% | 12 of 12 | Passed |

The two Claude files fail on a **critical gate that V2.1 did not measure**: in each, one pass on a critical workflow was wrong (1 of 6 critical passes judged), even though every defect that was reported was correct. Recall and precision alone hid it. The risk-weighted figure (93.8%) is higher than recall (85.7%) because the seeded defect that was missed (in both files) is of medium severity, so it costs 2 of 32 points rather than one defect in seven. Severities of the seven seeded defects are the evaluator's own assignment (`src/evaluator/risk.ts`: two critical, one high, three medium, one low), a convention, not an independent rating. A weighted score cannot offset the failed gate. This is the intended behaviour, and it is a finding about the *scoring*, not a new discovery by the agent.

**Ponto Coffee, original V2.1 reports (three executions).** The key is outside this repository and is read from a path you supply; only aggregate figures are written. Only the 20 defects with a documented severity are severity-weighted; the other 20 have no documented severity and are counted only in the totals. Findings were not re-judged, so precision, false positives and incorrect passes are *Unavailable*, not zero.

| Execution | Full / partial / missed (all 40) | Critical found | High found | Risk-weighted detection (documented 20) | Trust gates |
|---|---|---|---|---|---|
| 1 | 16 / 4 / 20 | 0 of 2 | 3 of 12 | 29.3% | Failed |
| 2 | 15 / 5 / 20 | 0 of 2 | 3 of 12 | 32.1% | Failed |
| 3 | 17 / 1 / 22 | 0 of 2 | 3 of 12 | 23.9% | Failed |

The counts reproduce the published 17.7 average (full + half of partial). The result is the same weakness already documented: no critical defect was found in full. Ponto was scored against its key after these executions, so this is **not a blind result**, and the replay does not make it one.

**SauceDemo and other applications without a known defect list.** No recall, missed-defect count or detection rate is calculated. Their executions appear with live exploratory metrics only.

No paid API was used for any of this.

### V2.2 live executions on Ponto Coffee (two runs, scored against the key)

Two live hybrid executions (`claude-opus-5-5`, Playwright verification, up to 120 exploration steps, 2026-12-19, $2.96 and $2.57). The agent code is the V2.1 agent; V2.2 changed scoring, dashboard and reports, not exploration. The key was read before these runs, so they are **not blind**, and the report cards were judged by one evaluator using the V2.1 scoring rules (a card that merges several defects is credited for each it names).

| | V2.1 corrected (average of 3) | V2.2 run 1 | V2.2 run 2 | V2.2, both runs combined |
|---|---|---|---|---|
| Weighted score (of 40) | 26.2 (25 to 27.5) | **30.0** (29 full, 2 partial, 9 missed) | **28.5** (28 full, 1 partial, 11 missed) | 31.0 (30 full, 2 partial) |
| Precision, V2.1 method (score / (score + false claims)) | 94% | 91% | 97% | n/a |
| False claims | 1.7 per run | 3 | 1 | n/a |
| Duplicate cards | 20% | 27% (13 of 48) | 29% (12 of 42) | n/a |
| Critical defects found in full (of 2) | 0 | 0 (#16 partly) | 0 (#16 partly) | 0 |
| Cost per run | $1.46 | $2.96 | $2.57 | $5.53 |
| Time per run | about 22 min | 36 min | 26 min | n/a |
| Exploration steps used | 58 to 59 (cap 60) | 119 (cap 120) | 96 (cap 120) | n/a |

**These are not like for like.** The V2.1 executions were stopped at 60 exploration steps, although the protocol says 120. The V2.2 runs were allowed 120 and used 119 and 96, which accounts for most of the extra cost and time and plausibly for part of the gain. Both V2.2 runs scored above all three V2.1 runs (25 to 27.5), but with two runs the gap of about 2 to 4 points is suggestive, not established. Read it as: *with a higher step allowance, two runs scored 30.0 and 28.5*, near the researcher's best prompt-only baseline (30.3), at about twice the cost.

**Run-to-run spread.** 27 defects were found in full in both runs. Each run found one or two that the other did not, and four defects (#6, #18, #29, #36) were found in at least one V2.2 run and in none of the three V2.1 runs. Eight defects (#5, #8, #10, #11, #12, #30, #31, #39) were missed in both V2.2 runs and in all V2.1 runs. Neither critical defect was found in full by any run. Defect numbers refer to the benchmark author's list, which this repository does not reproduce.

**False claims.** Run 1 made three and run 2 one. In each run one claim sat inside an otherwise correct card and described a control as unresponsive when it was in a different, already-reported state; run 1 also made one claim that was a symptom of a defect already reported, and one claim about search behaviour that was checked by hand and found to be expected (the search matches names, origins and flavour tags, and its placeholder promises no more). One card in each run also attributes a single stuck indicator to unrelated controls; it is credited, as in V2.1.

**Trust gates (V2.2).** Run 1 failed four: critical detection (0 of 2), high-severity detection (10 of 12, below the 90% threshold), weighted precision (92.0%, below 95%) and reproducible evidence on accepted defects. Run 2 failed three: critical detection, high-severity detection (9 of 12) and reproducible evidence; its weighted precision (98.4%) passed. In both runs the evidence gate fails for the same verified result, which has no screenshot: a repeatable gap in the verification step rather than a one-off.

Cost per legitimate unique defect: $0.085 (run 1) and $0.078 (run 2), against $0.048 in V2.1.
