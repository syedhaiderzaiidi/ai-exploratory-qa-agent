# Quality model (V2.2)

How the agent's results are measured, gated and reviewed. Everything here is computed from stored facts, by pure functions in `src/quality/`, and shown on the dashboard's Overview, Defects, Coverage and Cost views. Nothing in this model is a release decision.

## Two kinds of metric, kept apart

| | Benchmark metrics | Live exploratory metrics |
|---|---|---|
| When | The application has a **known defect list** (the bundled demo store, an external benchmark) and the list was passed to the scorer | Any other application |
| Detection rate, recall, missed defects | Yes | **Not calculated.** The type has no such field |
| Precision, false positives | Yes, against the list | Reviewer acceptance, once people have decided |
| Examples | Risk-weighted detection, weighted precision, incorrect passes | Findings, accepted defects, risk-weighted findings, coverage, cost per accepted defect |

Without ground truth the number of defects that *exist* is unknown, so recall and "missed" are never shown for an unfamiliar application. Every figure on the dashboard says which basis it has.

The original V2.1 metrics (precision, recall, true/false positives, false negatives, cost per confirmed defect) are unchanged and still reported, so historical comparisons stay valid.

## Severity weights

Stored severities (`critical`, `major`, `minor`, `trivial`) are read as Critical, High, Medium, Low. Defaults: **10, 5, 2, 1**. Stored data is never rewritten.

* **Risk-weighted detection** = earned points / possible points over the known defects, where a partial detection earns half the weight (configurable). The strict per-severity rates count only full detections.
* **Weighted precision** = weight of correct claims / weight of all claims, using the severity the agent assigned.
* **Detection and precision by severity**, **critical requirement coverage**, **incorrect pass rate**, **false positives and negatives**, **unique vs duplicate findings** and **cost per accepted defect** are reported next to them.
* A defect with no recorded severity is counted as such, never silently given a weight.

## Trust gates

A gate has a threshold, a critical flag and a result: **Passed**, **Failed**, **Inconclusive** or **Not applicable**.

| Gate | Default | Critical |
|---|---|---|
| Critical seeded-defect detection | 100% | yes |
| High-severity seeded-defect detection | ≥ 90% | no |
| Weighted precision | ≥ 95% | no |
| Incorrect passes on known critical workflows | 0 | yes |
| Reproducible evidence on accepted defects | every accepted defect | yes |

* A failed critical gate gives an overall **Failed**, whatever the other scores. No aggregate can offset it.
* A gate whose input does not exist (no known defect list, nothing accepted yet) is **Not applicable**, not passed and not failed. An overall **Passed** needs every applicable critical gate to have passed (missing ground truth leaves the verdict **Inconclusive**).
* **The verdict describes the agent's reliability on the evidence listed. It is not release approval.** The notice is attached to every verdict, in the API, the dashboard and every report.

Operators tune weights, thresholds, critical categories and requirement ids in `<DATA_DIR>/quality.config.json` (or `QUALITY_CONFIG`). The file is validated on load; invalid values are rejected. It is not editable from the dashboard, so a tester cannot loosen the gates from the page that reports them.

```json
{
  "weights": { "critical": 10, "high": 5, "medium": 2, "low": 1 },
  "partialCredit": 0.5,
  "criticalCategories": ["auth", "cart", "checkout"],
  "criticalRequirementIds": [],
  "gates": { "high-detection": { "threshold": 0.9 }, "weighted-precision": { "threshold": 0.95, "critical": false } }
}
```

## Defect lifecycle

Derived at read time from stored facts and the append-only review log (`reviews.jsonl`). Original evidence and the discovery source are never altered.

| State | Meaning |
|---|---|
| AI-discovered | Found by the model, with no independent check yet and no human decision |
| Deterministically discovered | Found by a scripted check, no independent replay yet |
| Reproduced and verified | An independent check observed the real outcome in a fresh session. It does not repeat the model's own assertion |
| Awaiting human review | Not yet verified or decided |
| Human-accepted | A person accepted it |
| Rejected | A person rejected it |
| Duplicate | A person (or the signature merge) marked it as another record's repeat |
| Inconclusive | The check could not tell |

AI confidence is shown, labelled as not proof, and never moves a defect to accepted. **Review time** is reported only when a decision carries both the time the defect was opened and the time it was decided (0 to 12 hours); with no timing data it reads *Unavailable*.

## Reports

`/api/insights/reports/{defect|execution|executive|jira}` produce HTML, Markdown, JSON and PDF (and CSV for Jira). A defect report has the id, title, severity and business priority, verification state, discovery source, business impact, environment, safe account alias, preconditions, steps, expected and actual, before/after screenshots, console and network evidence, independent verification results, requirement, a reproduction script and the run id. A missing field reads **Not recorded** and is listed. All output passes the credential redactor first. Jira CSV cells that start with `=`, `+`, `-` or `@` are neutralised.

## Offline replay

`node scripts/replay-offline.ts` re-scores stored benchmark results with this model. It starts no browser, calls no provider and needs no key. Results are written as evaluation records labelled `offline-replay`, and nothing it produces counts as a new discovery. See [BENCHMARK-RESULTS.md](BENCHMARK-RESULTS.md#v22-offline-replay).
