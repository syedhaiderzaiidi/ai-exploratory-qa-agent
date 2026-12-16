# Roadmap

Ordered by what most limits the tool today. Nothing here is promised. The numbers come from the retrospective Ponto Coffee benchmark ([BENCHMARK-RESULTS.md](BENCHMARK-RESULTS.md)).

## To reach consistent 80% weighted detection

1. **Critical flows.** Neither Critical defect was fully found in any run. Add a destructive-action probe, collect the order-review state in the fixed Playwright journey and check cross-page rules on it, and describe what a failed submission wipes.
2. **Fixed probes.** Double click, one invalid field at a time with the rest valid, long search input, and a value kept after leaving a field.
3. **Detector faults.** A counter that appears late, and a link that disables the clipped-text rule.
4. **Step budget.** Runs used well under half of the exploration allowance; raise or adapt the cap so the probes above can run.

## Report quality

- One defect per card: some cards still merge distinct problems.
- Remove false "no visible response" claims and misattributed spinners at the source.
- Fewer repeated cards (about a fifth of items repeat another).

## Evidence

- Evaluate on an unfamiliar application whose defects are held by someone else, with three or more runs and a plain-prompt baseline using the same model.
- Measure human review time for the report.
- A second scorer for benchmark judgements.

## Product

- Optional authenticated multi-user mode and a database backend.
- Visual regression and performance budgets.
- Verified macOS and Windows CI runners.
