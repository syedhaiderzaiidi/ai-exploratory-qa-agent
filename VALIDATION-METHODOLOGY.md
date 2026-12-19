# Validation methodology

> **Provenance.** Commit hashes, tags and branch names in this document refer to the author's private development history, which is not part of this repository. They are kept as a record of what was frozen when; this repository starts from the final release state.

How a verdict is reached, how strong it is, and how the agent itself is tested.

## Principles

1. **The absence of an error is not success.**
   - A submission is *accepted* only on positive evidence: a success message, the expected text, the form giving way to a confirmation or a new page, or the page applying the value that was typed.
   - It is *refused* only on positive evidence: an error-toned message (announced or not), a field marked invalid, an error dialog, or browser validation.
   - Anything else is INCONCLUSIVE, or PENDING while a busy indicator is still showing.
2. **Reproduction is not correctness.** A replay shows that the same observation recurs, not that the expectation behind it was right. A finding is *confirmed* only when it reproduces **and** its evidence is strong or moderate. A weak failure that reproduces stays *suspected*.
3. **Explicit before inferred.** Each finding records whether its expectation comes from a written requirement (`explicit`) or from ordinary product expectations (`inferred`). An inferred preference is never a confirmed defect.
4. **Deterministic first.** The model chooses where to go and what to try. Every verdict comes from code: an oracle, an invariant or an audit rule.
5. **No claims of compliance.** Accessibility output lists violations of automated rules and keyboard checks. It never says a page conforms to WCAG.

## Evidence strength

| Strength | Meaning | Examples |
|---|---|---|
| strong | The verdict rests on measured values or on positive evidence | amounts that do not add up; a quantity moving the wrong way; a submission refused or accepted with a quoted message |
| moderate | Direct observation, but the rule itself has known gaps | layout rules; an axe-core result; an uncaught console error |
| weak | Indirect: text present or absent, an address, a clean console | `text_visible`, `url_contains`, a one-sided message without a before/after comparison |
| none | No verdict | inconclusive, blocked |

Coverage uses the same scale:
- **fully validated** needs strong evidence, at least two input variations (positive, negative, boundary …) and, for a workflow, a completed path
- **partially validated** is the most a single weak check can earn
- coverage is per viewport

## Classification

| Class | When |
|---|---|
| confirmed defect | Reproduced in a fresh session with strong or moderate evidence and an explicit expectation (or a universal invariant such as arithmetic) |
| suspected defect | Seen once, or weak evidence, or inferred expectation |
| accessibility violation | An axe-core rule or keyboard check failed |
| usability concern | Advisory measures (44 px touch targets) and subjective visual issues |
| automation failure | The agent could not act (element gone, timeout) |
| environment issue | Network or server failure unrelated to the feature |
| inconclusive | The oracle could not decide; listed so it is not mistaken for a pass |
| blocked test / observation | Out of scope, refused by policy, or a note without an oracle |

Findings with the same failure signature merge into one; the strongest class wins and the occurrences are kept.

## How the agent is tested

| Layer | What | Where |
|---|---|---|
| Unit | Each oracle, invariant, audit rule, the gate, coverage, dedupe and the provider request layout, using hand-built page states | `tests/unit/v2-*.test.ts`, `tests/unit/anthropic-provider.test.ts` |
| Integration, faulty and correct pairs | A small lab server (`tests/support/v2-lab.ts`) serves each page in a faulty and a correct form. Every faulty page must produce its finding and the correct one must not, run through the real runner and browser with a scripted provider | `tests/integration/v2-lab.test.ts`, `v2-outcome.test.ts` |
| Regression against the frozen code | The new test files were copied unchanged into a worktree of `67bbe17`; the faulty cases fail there and pass on v2 | V2-IMPROVEMENTS.md §4 |
| Demo store | Seven seeded defects and a clean configuration, scored by the separate evaluator against hidden ground truth | `npm run bench` |
| Hybrid loop | Gate decisions, mocked investigator, incremental-value accounting | `tests/integration/hybrid.test.ts`, `tests/api/hybrid.test.ts` |
| Architecture | No answer-key or evaluator imports in the agent, no code execution primitives, no benchmark-application names in agent code | `tests/unit/architecture.test.ts` |

Lab pages are generic shapes: a subscribe form, a contact form with a slow send, a basket with steppers
and a summary, a profile form, a layout page and a "load more" that does nothing. They name no
real product.

A check counts as validated only if it **fails on the faulty page and passes on the correct one**. Tests
are never weakened to pass. When a calibration change altered an existing expectation, the test was
replaced by a stricter one with a negative case (for example the viewport comparison).

## Benchmark discipline

- Ponto is a known regression application. Results there are labelled *retrospective* and do not show generalisation.
- A claim of improvement needs:
  - an unfamiliar application whose key is held by someone else
  - at least three runs per configuration at equal budget
  - a prompt-only baseline with the same model (the `direct` strategy)
- Historical scores, reports and spending records are not edited.

## V2.2: benchmark metrics versus live metrics

- Detection rate, recall and missed-defect counts exist only where a known defect list was passed to the scorer. For any other application they are **not calculated**; the live metrics type has no such field.
- The scorer lives outside the agent. `src/quality/` and `src/reports/` import no answer key and no application-specific name (enforced by `tests/unit/architecture.test.ts`); ground truth is passed in.
- Weights, gates and the lifecycle are described in [QUALITY.md](QUALITY.md). A trust verdict measures the agent's reliability on the evidence listed, never release readiness.
- Replaying stored results offline (`scripts/replay-offline.ts`) is allowed and labelled. It never counts as a new live discovery, and a replay of a benchmark that has been unblinded stays unblinded.
- Human review time is reported only when both timestamps exist.
