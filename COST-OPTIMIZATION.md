# Cost optimisation

> **Provenance.** Commit hashes, tags and branch names in this document refer to the author's private development history, which is not part of this repository. They are kept as a record of what was frozen when; this repository starts from the final release state.

What v2 does to spend less per useful finding, and what is measured versus estimated. No paid API call
was made for v2; every figure here is offline.

## Where the frozen version's money went

From the evaluation's recorded spending: $6.88 over two runs. Reinvestigation took $1.77 (26%) and found
no new defect: it re-confirmed failures that Playwright had already reproduced. Exploration repeated
identical checks: 8 of 41 checks in one run and 8 of 21 in the other. Every request re-sent the full
system prompt, the tool schema, all requirements, the plan and the whole page observation at the full
input price.

## Levers in v2

| Lever | Where | Effect |
|---|---|---|
| Prompt caching | `providers/anthropic.ts` | Tools, system prompt and a `<run_context>` block (requirements, plan, objectives, credential placeholders) form a stable prefix with `cache_control`. Only the dynamic tail (recent steps, coverage, guidance and observation) is sent fresh. |
| Compact observation | `compactObservation` | Drops null, false, empty strings and empty collections; caps any string at 400 characters. |
| Unchanged marker | same | An observation identical to the previous one is flagged `unchanged_since_previous_decision="true"` so the model does not re-read it as news. |
| Repeat refusal | `intel.ts` | The same check on an unchanged page is refused without a model call to judge it. |
| No-progress stop | `intel.ts` | After `maxUnchangedStates` (default 6) steps with nothing perceivable changing, refusals included, exploration stops. |
| Deterministic detectors | `oracles/`, `audit/` | Invariants, accessibility, keyboard and layout audits run in the browser with no model cost. They take work off the model rather than adding prompts for it. |
| Expected-value gate | `hybrid/investigate.ts` | Playwright-reproduced failures are confirmed without AI; AI is used only to reach a state Playwright cannot. Per-investigation token limit (`maxTokensPerInvestigation`, default 250,000) and an early stop when the page stops changing. |
| Vision off | `audit/vision.ts` | Layer-2 visual review is disabled by default and only ever looks at selected regions. |
| Accounting | `runner.ts`, `pricing.ts` | Usage per phase (plan, explore, explore-mobile/tablet, reproduce) with cache reads and writes, and `incremental` in hybrid reports: AI runs, spend, tokens, new discoveries, re-confirmations, decisions settled by the gate. |

## Measured (offline, characters)

`node scripts/measure-requests.ts` runs the rule-based harness on the demo store. At each decision it
hands the same context to the live provider wired to a recording client (no network). It rebuilds the
frozen version's request with that version's formula. The frozen system prompt plus tool schema was
3,977 characters per call (measured from `67bbe17`).

| 79 decisions | Frozen: sent at full price | v2: sent fresh | v2: cacheable prefix |
|---|---|---|---|
| combined store | 755,268 | 305,201 | 674,186 |
| clean store | 759,446 | 309,483 | 674,186 |

The v2 prefix is larger than the frozen one because the structured prompt is longer: about 8,500
characters, read 78 times out of 79 from cache.

## Estimated

These figures use the provider's own estimate of 3 characters per token and the recorded Claude Opus 5.5
prices: $4 per million input tokens, $0.20 per million cache-read tokens, cache writes at 1.25× input.
They are not billed amounts.

| Input side of one 79-decision run | Frozen | v2 |
|---|---|---|
| fresh input | ≈ 252k tokens → $1.01 | ≈ 102k tokens → $0.41 |
| cache write (once) | — | ≈ 2.8k tokens → $0.01 |
| cache reads | — | ≈ 222k tokens → $0.04 |
| **total input** | **≈ $1.01** | **≈ $0.46 (about 54% less)** |

Caveats:
- Output tokens and adaptive-thinking tokens are not included and are unchanged by caching.
- The cache lives for 5 minutes. A pause longer than that between decisions costs one extra write.
- The live budget reservation still assumes the worst case (every input token a cache write) so a cache miss can never overspend.
- Claude Haiku has no recorded cache-read price in `pricing.ts`, so its cache reads are charged at the full input price, which overstates its cost.

## Not measured

- The real cache-hit rate.
- Whether the shorter fresh tail changes the model's decisions.
- What the gate would have saved on a live run.

Measuring these needs a budgeted live run, which this release did not make.
