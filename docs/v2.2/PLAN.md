# V2.2 implementation plan

Branch: `v2.2/development`, cut from `release/v2.1-public` (734fe42). Nothing here is pushed or released without the owner's approval. No paid API call is part of this plan; every validation step is offline.

## Baseline (recorded before any V2.2 change)

| Check | Result on 734fe42 |
|---|---|
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run test:unit` | 17 files, 230 tests passed |
| `npm run test:api` | 2 files, 17 tests passed (48 s) |
| `npm run test:integration` | recorded in `docs/v2.2/BASELINE.md` |
| Playwright e2e | recorded in `docs/v2.2/BASELINE.md` |

## What already exists, and is reused

| Requested capability | Already in V2.1 | V2.2 work |
|---|---|---|
| Severity | `critical / major / minor / trivial` on every finding and defect | Map to `critical / high / medium / low` for weighting; stored data is not rewritten |
| Precision, recall, FP, FN, reproduction rate | `src/evaluator/score.ts`, demo-store ground truth, `npm run bench` | Untouched. A risk layer is added beside it |
| Duplicate merging | `agent/dedupe.ts` (signatures, occurrences), hybrid registry grouping | Counted as unique vs duplicate; duplicate groups shown |
| Cost per confirmed defect, tokens, phases | `Metrics`, `Usage.byPhase`, ledger | Cost per *accepted* defect added; both shown |
| Human review | `review.ts`, append-only `reviews.jsonl` | Optional `openedAt` so review time exists only when measured |
| Discovery source | `Defect.discovery` (`ai`, `deterministic`, `both`, `assisted`), `Finding.discoverySource` | Preserved unchanged through the lifecycle |
| Reports | JSON, Markdown, HTML for runs and hybrid executions; before/after evidence; account alias; business impact | Rebuilt on one report model; PDF, Jira CSV, executive summary added |
| Coverage | `CoverageRow`, v2 coverage model | Reused; critical-workflow coverage added |
| Dashboard | React 19 + Vite, 6 views | Redesigned on the same stack, no new dependency |

Not present before V2.2: severity weights, trust gates, an explicit lifecycle, PDF/CSV export, executive summary, run comparison and trends.

## Design

1. **`src/quality/`** — pure functions, no I/O, no ground-truth data. Weights, benchmark metrics, live metrics, trust gates, lifecycle, defect records, filters, trends, comparisons. Importable by the server and the dashboard. Ground truth is always *passed in*; it is never stored here.
2. **Benchmark metrics and live metrics are different types.** Live metrics have no recall or missed-defect field, so they cannot be shown by accident.
3. **Trust gates** judge the *agent's reliability*. They never say whether an application may be released. Any failed critical gate makes the verdict *Failed*; a verdict of *Passed* needs every critical gate to pass.
4. **Lifecycle** is derived from stored facts plus append-only review decisions. Original evidence and discovery source are never altered.
5. **Reports** are built once as a model (`src/reports/`) and rendered to HTML, Markdown, JSON, Jira CSV, PDF (Chromium, already a dependency) and an executive summary. All output passes a redaction step.
6. **Dashboard** reads server-computed view models (`/api/insights/*`). Anything the data does not hold renders as "Unavailable".
7. **Offline replay** (`scripts/replay-offline.ts`) re-evaluates stored reports. It imports no provider and makes no network call. Its output is labelled as replay and never counts as a new discovery.

## Backward compatibility

- Stored run and hybrid reports keep `schemaVersion: 1`. No migration; new fields are derived, not saved into old files.
- `src/evaluator/*` and `npm run bench` output are unchanged; the risk layer is additive.
- Historical benchmark files in `benchmarks/results/` are not edited.
- Reports saved before V2.1 (no `v2`, `kind`, `findingLedger`) must still load; tests use trimmed fixtures of that shape.

## Acceptance criteria

1. Weights default to 10/5/2/1, are configurable and validated; negative or non-numeric weights are rejected.
2. Benchmark metrics: risk-weighted detection, detection and precision by severity, critical requirement coverage, incorrect pass rate, FP, FN, unique vs duplicate, cost per accepted defect. A ratio with an empty denominator is *unavailable*, never 0 or 100.
3. With no ground truth the output contains no recall, no missed-defect count and no false-negative count. A test asserts the keys are absent.
4. Gate boundaries: exactly 90.0% High detection passes, 89.9% fails; weighted precision 95.0% passes, 94.9% fails; one incorrect critical pass fails. A failed critical gate forces *Failed* whatever the aggregate score.
5. No text anywhere states or implies release approval.
6. A finding reaches *Reproduced and verified* only through independent deterministic evidence; AI confidence alone never does. A verification that only repeats the original assertion is flagged and does not count.
7. Review time appears only when both timestamps exist.
8. Every visible dashboard number traces to stored execution data; missing data shows "Unavailable".
9. Every defect report carries the fields listed in the brief when the data exists, and says "Not recorded" when it does not. No credential value appears in any export.
10. Lint, typecheck, unit, integration, API, build and Playwright e2e pass. Dashboard and exported reports are checked from real screenshots at desktop, tablet and phone widths.
11. Offline replay of the stored Ponto and SauceDemo executions runs with no API key present and states that it adds no discoveries.
12. Handoff documents before/after screenshots, offline comparison, limitations and risks, with nothing invented.

## Phases and order

0 audit and baseline → 1 evaluation engine → 2 trust gates → 3 lifecycle → 4 dashboard → 5 reports → 6 validation and replay → 7 documentation and handoff. Each phase is committed separately; tests are written before the code they cover.

## Decisions taken without asking (flag if you disagree)

- Severity mapping `major → high`, `minor → medium`, `trivial → low`.
- Severity of the seven demo-store seeded defects is assigned in the evaluator (see `src/evaluator/ground-truth.ts`) as an explicit, editable table.
- The Ponto answer key and its evaluation files stay outside the repository. Replay reads them from a path you supply; only aggregate numbers are committed.
- "Critical workflow" defaults to the requirement categories `auth`, `cart` and `checkout`, and is configurable.
