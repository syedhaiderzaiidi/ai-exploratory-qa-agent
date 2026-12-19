# Changelog

Versions follow the `package.json` version. Dates are from commit history.

## 2.2.0 (research preview)

An upgrade of 2.1, not a rewrite: the agent, oracles, hybrid verification, storage format and run history are unchanged and still read. See [QUALITY.md](QUALITY.md).

### Added
- **Risk-based evaluation** (`src/quality/`): configurable severity weights (10 / 5 / 2 / 1), risk-weighted detection, weighted precision, per-severity detection and precision, critical requirement coverage, incorrect-pass rate, false positives and negatives, unique vs duplicate findings, cost per accepted defect. The original recall/precision figures are kept. Benchmark and live metrics are separate types; live metrics have no recall or missed-defect field.
- **Trust gates** with Passed / Failed / Inconclusive / Not applicable results. A failed critical gate prevents an overall pass. Every verdict carries the notice that it is agent reliability, not release approval. Settings come from `quality.config.json`, not the dashboard.
- **Defect lifecycle**: AI-discovered, deterministically discovered, reproduced and verified, awaiting human review, human-accepted, rejected, duplicate, inconclusive; derived from stored facts and the append-only review log. Discovery attribution and original evidence are preserved. Review time is recorded only when timing exists (`openedAt`).
- **Enterprise dashboard**: Overview (trust verdict, gates, KPIs, severity and coverage charts), Execution history (compare, trends, filters), Defect management (search, severity / verification / discovery filters, duplicate grouping, evidence, review), Coverage, Cost analytics. Missing data reads *Unavailable*. Responsive and axe-clean.
- **Reports**: defect, full execution and executive summary reports as HTML, Markdown, JSON and PDF, plus a Jira-compatible CSV. Each defect report includes a reproduction script. Credentials are redacted from every format.
- **Offline replay** (`scripts/replay-offline.ts`) of stored benchmark and Ponto results, labelled as replay.
- `scripts/score-external-run.ts` records a reviewer's card-by-card judgments of a stored execution against an external key as an evaluation, so the dashboard can show benchmark metrics for a live run. The key and judgments stay outside the repository.
- New API: `/api/insights/*` (overview, executions, defects, review, reports). New docs: `QUALITY.md`, `docs/v2.2/`.

### Changed
- The dashboard's navigation is a sidebar; the previous Results, Live, New run and Hybrid views remain under *Run*.
- Reinvestigation runs are counted as part of the hybrid execution that started them.
- Benchmark scoring judges a pass once per requirement and check type: a check that failed in the state that exposes a seeded defect is not also counted as a wrong pass.

### Not changed
- Stored reports, `schemaVersion`, benchmark results and spending records. No paid API call was made to build or validate 2.2.

## 2.1.0 (research preview)

### Fixed
- **Reporting integrity.** The hybrid report forwarded only suspected, check-less findings and silently dropped accessibility, usability and some confirmed ones, replacing the run's own title, expectation and severity. Every problem-class finding now reaches the report; accessibility and usability findings have their own sections; the report states how many findings were recorded, shown and missing and starts with `REPORT INCOMPLETE` if any is lost. Replayed offline on three recorded benchmark runs: 125 of 125 observations accounted for, average score 17.7 → 26.2 of 40.
- **Anthropic compatibility.** `next_action` is no longer a strict tool (the API caps strict schemas at 16 union-typed parameters; it has 18). Replies are still Zod-validated. Tests guard the limit.

### Changed
- Live mode has no default spending allowance: `LIVE_AGGREGATE_CAP_USD` and `LIVE_VERIFIED_FUNDS_USD` default to 0 and must be set explicitly. The author's personal hard-coded ceiling and `LIVE_LIFETIME_HARD_CAP_USD` were removed; `live-eval.yml` uses its budget input as the ceiling.
- Copyright holder is Syed Haider Zaidi (MIT license unchanged).
- Public documentation rewritten; internal handoff notes moved to `docs/history/`.

## 2.1.0 - 2026-12-14
- Guided regression mode with attended sign-in and a write guard.

## 2.0.0 - 2026-12-14
- Evidence-based outcome oracles, state-change invariants, free accessibility and responsive audits, coverage model, gated reinvestigation, cheaper live runs, calibration on an offline lab.

> Earlier entries describe the author's private development history, which is not included in this repository (it starts at 2.1.0 research preview).

## 1.x - 2026-12-13/14
- Vertical slice, dashboard, deterministic harness, benchmark and evaluator, live Claude provider, SauceDemo adapter, self-contained reports, hybrid AI exploration with independent Playwright verification, generic compatibility for client-rendered shops (tags `ponto-benchmark-frozen`, `ponto-benchmark-postfix`).
