# Ponto Coffee blind benchmark: protocol

> **Provenance.** Commit hashes, tags and branch names in this document refer to the author's private development history, which is not part of this repository. They are kept as a record of what was frozen when; this repository starts from the final release state.

Written before any scored execution. Results are reported separately and are **not** scored against an answer key here.

## Integrity

- Application: `agent-qa-experiment` at `20ec37eed064abb5eb27af74c6f46dd978f1ea01`, only its production `dist` served, on loopback, by [`scripts/serve-static.ts`](scripts/serve-static.ts) (GET/HEAD only; dotfiles, source maps and anything outside `dist` answer 404).
- Not opened: the application source, `experiment/`, `results/`, `prompts/`, earlier benchmark reports, any answer key. No online search.
- Baseline framework: `097d4a8` (146 unit, 17 API and 38 integration tests passing).
- Requirements: [`docs/ponto-requirements.md`](docs/ponto-requirements.md), written before any verification result existed.

**What the preparer saw.** Compatibility work meant looking at the rendered pages and, later, at unpaid dry-run results, so whoever prepared this had seen some application behaviour. The requirements were written before the dry runs and state feature-level expectations only; the engine changes add ways of reading and driving pages, not expected defects. This is a single-operator setup, not a double-blind one.

## Compatibility changes since 097d4a8

All are generic; none names the application, a product, a route or a selector of its own.

| Gap | Change |
|---|---|
| Product cards and basket lines without tables or an adapter | Recognised by shape: one name plus a price; a line also shows a quantity. Includes "2 × Name" summary lines. Used only when the older `article`/`table` readers find nothing. |
| Icon-only buttons | Named `unlabelled button N (Item)` so they can be told apart and replayed. |
| Controls belonging to an item | Carry the item's name; an "Add to bag" on an item's own page belongs to that item. "bag" is read like "cart" and "basket". |
| Form validation | Inline field messages and browser-native validation count as shown errors, in addition to `role="alert"`. |
| Text outside `<main>` | Header, footer and pop-up text is observed (`outsideText`). |
| Asynchronous rendering | Waits for 250 ms of an unchanging server-rendered page (400 ms after a change), 900 ms on a script-rendered one and 1 s after typing in a search field, loading markers gone and no disabled "…" button, at most 5 s. A click now settles once, not twice. |
| Reload and hash routes | Navigating to the current `#/` address reloads; the page type is read from the fragment. |
| Currency | `€` and `£` are parsed and reported as shown. |
| Checks | Add from the item page when the list has no add button; judge a silent add by the basket; add twice where there is no quantity field; city, street and phone fields; shipping included in totals; "order placed" counts as confirmation; only checkout fields decide whether a form was accepted. |
| Criteria | Sign-up and newsletter wording is no longer read as sign-in or checkout. |
| Spend limit | The owner's authorised cumulative total, set explicitly in the environment. The ledger was not edited. |

Tests: [`tests/integration/compat.test.ts`](tests/integration/compat.test.ts) against an offline shop ([`tests/support/hash-shop.ts`](tests/support/hash-shop.ts)).

## Run configuration (every scored execution)

| Setting | Value |
|---|---|
| Model | `claude-opus-5-5`, low effort (the configured default) |
| Mode | `hybrid`, no credentials (the shop needs none) |
| Target | `http://127.0.0.1:4530/`, fresh browser context per exploration, check and reinvestigation |
| Exploration step limit | 120 |
| Execution budget | $5.25, of which 30% is held back for reinvestigation |
| Reinvestigation limits | framework defaults: 12 discrepancies, 2 attempts, 25 actions, $0.50 each |
| Time limit | 60 minutes |
| Viewports | 1280 × 800; 375 × 812 for the responsive check, and wherever the model chooses |

The authorised $7.00 does not pay for three executions of this size. One full execution comes first; a further one is run only if the money left can fund it usefully, and is labelled if its budget differs.

```powershell
$env:AUTHORIZED_TARGETS='http://127.0.0.1:4530'; npm run hybrid -- hybrid --target http://127.0.0.1:4530/ --requirements docs/ponto-requirements.md --provider anthropic --budget 5.25 --steps 120 --max-minutes 60
```
