# Test strategy

## Goals

- Prove that verdicts, classification and containment behave correctly without depending on a model.
- Exercise every failure path a user can hit: bad input, unauthorized targets, missing keys, browser failures, model timeouts, malformed model output, budget exhaustion and cancellation.
- Keep the default suite offline, deterministic and free. No test makes a paid API call.

## Layers

| Layer | Location | Runner | Scope |
|---|---|---|---|
| Unit | `tests/unit` | Vitest | Pure logic: schemas, requirement parsing, policy, redaction, oracles, ledger arithmetic, live provider with a fake `MessagesClient`, harness decisions, report rendering and escaping, scoring, architecture rules |
| Integration | `tests/integration` | Vitest + real Chromium | The runner against an in-process demo store and a hostile test site; scripted providers simulate prompt injection, timeouts and malformed output |
| API | `tests/api` | Vitest | The HTTP server in-process: validation, hardening, live-mode refusal, SSE, exports, cancellation, concurrency |
| End to end | `tests/e2e` | Playwright Test | The built dashboard and the demo store through the browser, with page objects (`tests/e2e/pages`) and axe-core accessibility scans |
| External smoke | `tests/smoke.spec.ts`, `tests/external/` | Playwright Test | Optional functional checks of SauceDemo (login, inventory, sorting, cart, checkout, logout); excluded from offline runs and CI. The adapter itself is covered offline in `tests/integration/adapter.test.ts` |
| Benchmark | `bench/` | Node | Detection quality against hidden ground truth (see BENCHMARK-RESULTS.md) |

## Test doubles

- **`ScriptedProvider`** (`tests/support/fixtures.ts`) returns a fixed sequence of actions, can hang to trigger timeouts, and can return invalid output.
- **Fake `MessagesClient`** stands in for the Anthropic SDK in unit tests, returning tool calls, refusals, malformed input or errors, with usage figures for ledger checks.
- **Hostile site** (`tests/support/hostile-site.ts`) serves off-scope links, third-party requests and injected instructions.

Mocks are always labelled. A report produced by the harness says "Deterministic harness (no AI)" and its usage is flagged `mock: true`.

## Negative and error cases

| Case | Expected behavior | Test |
|---|---|---|
| Invalid credentials | Run completes; dependent scenarios are blocked tests, not defects | integration |
| Unauthorized target | Refused before a browser starts (runner) or with 403 (API) | integration, API |
| Missing API key / live disabled | 409 with reasons; no run started; nothing substituted | API, unit |
| Browser launch failure | Run fails with `failureKind: infrastructure` | integration |
| Model timeout | Retried, then the run fails with `failureKind: provider` | integration, unit |
| Malformed model output | Retried, then provider failure; usage still charged | integration, unit |
| Budget exhaustion | Run stops gracefully, keeps partial results | integration, unit |
| Prompt-injected navigation | Refused by policy; third-party traffic blocked | integration, unit |
| Oversized, malformed or cross-origin requests | 413 / 400 / 415 / 403 / 421 | API |

## Accessibility

The e2e suite runs axe-core on each dashboard view and fails on serious or critical violations. A keyboard test checks that the first Tab press focuses the skip link at a 375 px viewport. The Playwright MCP walkthrough (`npm run mcp:walkthrough`) reads the accessibility tree as an assistant would, which caught one issue: the Defects tab's accessible name read "Defects7"; the count now has screen-reader text.

## Running

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run test:api
npm run build && npm run test:e2e
npm run bench -- --quick --repeats 1
npm run scan:secrets
```

E2E uses ports 4400 and 4410 and a separate data directory under `test-results/`. Benchmarks write raw runs to `data-bench/` so they never mix with dashboard history.

## Entry and exit criteria for a change

- Lint and type-check clean.
- All unit, integration, API and e2e tests pass.
- Quick benchmark: no false positives on the clean store and no false negatives on the combined store.
- Secret scan clean.
