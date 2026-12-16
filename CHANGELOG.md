# Changelog

Versions follow the `package.json` version. Dates are from commit history.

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
