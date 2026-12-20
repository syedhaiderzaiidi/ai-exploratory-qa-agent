# Known limitations (v2.2)

## Evidence and measurement

- **Live evidence for v2.1 is one external benchmark.** Three live hybrid executions on the Ponto Coffee application (about $1.46 each) are the only live v2.1 runs. Detection on other applications, other models and other viewports is unmeasured. The live demo-store numbers in [BENCHMARK-RESULTS.md](BENCHMARK-RESULTS.md) are from version 1.
- **Built by the same authors as the test targets.** The demo store and lab pages were written alongside the agent, so they show the detectors work, not that they generalise.
- **Ponto is no longer blind.** The model never saw the answer key during a run, but the key was read when scoring version 1 and lessons from it shaped v2 and v2.1. Any result there is retrospective. Generalisation needs an unfamiliar application with an independently held key.
- **Single runs.** Offline comparisons were run once per configuration; the harness is deterministic, but browser timing can still vary.

## Oracles and detectors

- **Outcome oracle.**
  - It reads words and styling. A refusal or confirmation in an unusual phrasing, an image, or only a colour change without words is missed, and the result is INCONCLUSIVE, not a pass.
  - Non-English pages are not supported.
- **Persisted state** is checked only where it is visible: after a reload, on another page or in a counter. The agent never reads server databases or APIs.
- **Invariants are heuristics.**
  - Quantity steppers are recognised by number inputs and steppers with increase/decrease wording.
  - Money relations are recognised by labels (subtotal, delivery, shipping, tax, discount, total).
  - Pages built differently may be missed, or, less often, flagged wrongly. The clean demo store and the clean lab pages produce no false defect, but that is a small sample.
- **Viewport comparison** pairs measurements by address. Two visits to one address with different content are compared only when they hold nearly the same controls. A control hidden on a phone may still be missed if the contents changed between visits.
- **Accessibility.**
  - axe-core finds a subset of WCAG failures.
  - The keyboard walk covers Tab order, visible focus and dialogs, not every interaction pattern.
  - Screen-reader behaviour is not tested.
  - Results never establish conformance.
- **Contrast** is computed from rendered colours of text over its nearest solid background. Text over images or gradients is skipped.
- **Visual Layer 2** (AI vision) is an interface with a mock only; it was disabled for this release and is untested live.

## Scoring and reporting

- **The bundled evaluator** (`src/evaluator/score.ts`) matches confirmed findings by requirement id and check type. A confirmed invariant finding with no check type counts as a false positive there even when it is right. The evaluator was left unchanged so historical scores stay comparable; v2's offline tests assert on finding signatures instead.
- **The legacy single-run HTML export** (`src/agent/reporting.ts`, `/api/runs/:id/export?format=html`) has not been extended with the v2 fields; the V2.2 HTML, Markdown, JSON and PDF reports (`/api/insights/reports/*`, `src/reports/`) include all V2 and V2.2 fields.
- **Dedupe** merges by failure signature (rule, path, element, normalised expectation). Two distinct faults that share all four merge; one fault seen on two different paths stays two findings.

## Runtime

- **The provider is stateless per call.** Each decision is a new request with a cached prefix, not a growing conversation. That keeps cost bounded but means the model sees only the recent steps it is given.
- **Time.** Audits add about 1–2% to an offline run on the demo store. On pages with many states, axe-core runs (once per new state and viewport) dominate.
- **Mobile is emulated** by viewport size in Chromium, not by a real device or touch events.
- **Mocked haiku price.** Claude Haiku has no recorded cache-read price, so cost estimates for it are pessimistic.
- **Reinvestigation gate.** The gate trusts Playwright reproductions. A wrong deterministic check would now be confirmed without an AI second look; v1 spent money on that second look but, in the evaluation, it never caught an error.

## Detection and reporting (measured on Ponto Coffee, three runs)

- **Critical defects:** neither Critical defect was found fully in any run.
- **Ten of 40 seeded defects were missed in every run.** Causes: techniques never used, flows never reached, unsuitable test data, detector blind spots.
- **False claims:** about 1.7 per run (for example "no visible response" on controls that do respond).
- **Repeats and merged cards:** about a fifth of report items repeat another, and some cards merge distinct problems.
- **The reporting correction** was evaluated by offline replay of recorded runs, not by a new live run.
- **Cost and speed:** about 22 minutes and $1.46 per run, against a plain checklist prompt that scored higher in the researcher's runs in about 3.5 minutes.
- **No default spending allowance.** Live mode stays blocked until `LIVE_AGGREGATE_CAP_USD` and `LIVE_VERIFIED_FUNDS_USD` are set explicitly.

## V2.2 quality model

- **Weights are conventions, not measurements.** 10 / 5 / 2 / 1 and the gate thresholds are defaults; change them in `quality.config.json` and record why.
- **Severity of the Ponto defects is documented for 20 of 40.** The rest are excluded from severity-weighted figures; the Ponto replay re-uses published per-defect judgments and does not re-judge findings, so precision there is *Unavailable*.
- **Replays add nothing new.** They re-score recorded reports; they say nothing about how the agent would do today.
- **Defect-level lifecycle needs people.** Nothing is *human-accepted* until someone decides, so cost per accepted defect and review time are *Unavailable* on all stored executions.
- **Critical-workflow coverage** treats requirement categories `auth`, `cart` and `checkout` as critical unless configured; applications that name things differently need the config.
- **PDF export** needs the Playwright Chromium already used by the agent; if it is missing the server says so and the other formats still work.
- The dashboard is still a local single-user tool; the review controls have no sign-in and record no reviewer identity.
