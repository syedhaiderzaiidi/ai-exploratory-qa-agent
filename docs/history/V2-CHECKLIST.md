# Version 2.0 implementation checklist and handoff

> **Provenance.** Commit hashes, tags and branch names in this document refer to the author's private development history, which is not part of this repository. They are kept as a record of what was frozen when; this repository starts from the final release state.

Branch `v2/development`, started from `67bbe17`. The frozen benchmark agent is tag
`ponto-benchmark-frozen` (`f8726bf`); the first post-freeze fix is tag `ponto-benchmark-postfix` (`67bbe17`).
Neither tag may be moved. Historical reports in `data/` and `benchmarks/results/` are not edited.

Rules that apply to every item: no Ponto-specific code, selectors, product names or answer-key content;
no paid or live model calls; Ponto-based numbers are labelled *retrospective regression*.

Resume by reading this file, then `git log --oneline v2/development`.

| # | Item | Status |
|---|---|---|
| 1 | Root-cause analysis (V2-IMPROVEMENTS.md, section 1) | done |
| 2 | Page-state capture and before/after diff (`src/agent/oracles/state.ts`) | done |
| 3 | Submission outcome oracle with INCONCLUSIVE (`oracles/outcome.ts`) | done |
| 4 | Exact minor-unit money and business-rule invariants (`oracles/money.ts`) | done |
| 5 | Post-action invariant engine / unexpected-behaviour detection (`oracles/invariants.ts`) | done |
| 6 | Evidence-backed `suspect` action for the model | done |
| 7 | Layout, image, contrast, touch-target audit (`audit/layout.ts`) | done |
| 8 | axe-core + placeholder-label + keyboard audit (`audit/a11y.ts`, `audit/keyboard.ts`) | done |
| 9 | Optional vision layer, off by default, mock only (`audit/vision.ts`) | done |
| 10 | Viewport plan and per-viewport coverage (`strategy/viewports.ts`) | done |
| 11 | Heuristic catalogue and adaptive selection (`strategy/heuristics.ts`) | done |
| 12 | Coverage model with validation strength (`strategy/coverage.ts`) | done |
| 13 | Compact / delta observations and prompt caching | done |
| 14 | Expected-value gate for reinvestigation | done |
| 15 | Failure-signature deduplication and richer finding fields | done |
| 16 | Comparative execution strategies + compare script | done |
| 17 | Offline fixtures (faulty/clean pairs) and tests | done |
| 18 | Full verification: unit, integration, API, e2e, bench, history, lint, types, secrets | done |
| 19 | Docs: README, ARCHITECTURE, HYBRID-VERIFICATION, V2-IMPROVEMENTS, VALIDATION-METHODOLOGY, KNOWN-LIMITATIONS, COST-OPTIMIZATION | done |
| 20 | Commit, push branch (private repo), CI green | pending |

## Progress notes

- Offline proof against the frozen code: `tests/integration/v2-outcome.test.ts` was copied unchanged into a
  detached worktree at `ponto-benchmark-postfix`; the two faulty cases fail there (both judged "pass") and
  pass on v2. The clean cases pass on both.
- Lab fixture (`tests/support/v2-lab.ts`) drove five corrections (see V2-IMPROVEMENTS.md, "Found by the lab").
- `npm run compare:modes` runs the five modes offline with the rule-based harness ($0).
- Quick benchmark regression found and fixed (out-of-range quantity inconclusive; console error rated weak);
  frozen vs v2 quick bench: both 7/7, 0 FP; durations 157.8 s vs 160.1 s.
- Clean-store false positive "visible at 1280px but not at 375px" fixed (viewport comparison pairs by
  address only when the page holds the same controls).
- Three v1 runner tests used identical repeated checks as filler; v2 refuses those. Fillers made distinct;
  the guard test now asserts the stricter v2 refusal.
- `scripts/measure-requests.ts` measures request size offline (see COST-OPTIMIZATION.md).
- Done: 275/275 unit+integration+API, 20/20 e2e, lint, types, secret scan, build, quick bench 7/7 0 FP; pushed `v2/development` and the frozen tags.
