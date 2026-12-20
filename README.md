# Syed's Exploratory QA Agent

[![CI](https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%E2%89%A5%2024-339933.svg)](.nvmrc)
[![Deterministic Verdicts](https://img.shields.io/badge/Verdicts-Deterministic%20Oracles-10B981)](ARCHITECTURE.md)
[![Status](https://img.shields.io/badge/Status-Research%20Prototype%20v2.2-orange.svg)](#status)

An autonomous, evidence-backed **AI Exploratory QA Agent** that reads business requirements, drives a real browser with Playwright, runs deterministic functional, accessibility (`axe-core`), keyboard, and responsive audits, replays every failure in a fresh browser session, and reconciles AI findings against independent Playwright checks.

> **Engineering Principle:** A language model proposes what to try next; **deterministic code oracles, state invariants, `axe-core`, and independent fresh-session Playwright checks issue every pass/fail verdict.** AI confidence is never treated as proof.

---

## Status

**Research prototype, version 2.2.** It is a local, single-user tool measured against one external benchmark application and one self-built demo store with small samples. It is **not production-ready**, does not replace human QA engineers, and has not yet been shown to generalise to applications nobody has tuned it for. See [Known limitations](KNOWN-LIMITATIONS.md) and [Benchmark results](BENCHMARK-RESULTS.md).

---

## Dashboard Screenshots

Built on the unified dark obsidian-navy control plane shared across **Syed's AI Quality Engineering Suite**, with WCAG 2.0/2.1 AA compliance (`axe-core`) and responsive desktop, tablet, and mobile layouts.

| Overview & Trust Gates | Defect Management & Evidence |
|---|---|
| ![Overview with trust gates, risk-weighted KPIs, severity and coverage charts](docs/v2.2/screenshots/after-overview.png) | ![Defect management showing a confirmed, reproduced cart-total defect with expected/actual values and screenshots](docs/screenshots/05-defects.png) |

| Requirement & Critical Coverage | Hybrid Verification Modes |
|---|---|
| ![Coverage analytics showing desktop and critical workflow coverage](docs/v2.2/screenshots/after-coverage.png) | ![Hybrid verification tab showing free vs API-credit execution modes](docs/screenshots/09-hybrid-report.png) |

| Execution History & Comparisons | Cost & Token Analytics |
|---|---|
| ![Execution history with filtering, comparison, and trust verdicts](docs/v2.2/screenshots/after-history.png) | ![Cost and token analytics per execution and phase](docs/v2.2/screenshots/after-cost.png) |

---

## System Architecture

```mermaid
flowchart LR
  REQ[Business Requirements] --> AI["1. AI Exploration<br/>one typed browser action per turn"]
  REQ --> PW["2. Playwright Verification<br/>independent checks, fresh sessions"]
  AI -->|findings, written once| REC[3. Reconciliation]
  PW -->|results, written once| REC
  REC -->|disagreements only| INV[4. Bounded Reinvestigation<br/>free replay first]
  INV --> REG[Defect Registry]
  REC --> REG
  REG --> LED{{"5. Accounting Check<br/>recorded = shown + listed + missing"}}
  LED --> OUT[Dashboard · HTML · MD · JSON · PDF · Jira CSV]
  POL[Code-Enforced Policy: allow-list, redirects, fail-closed budget] -.-> AI
  POL -.-> PW
```

1. **Autonomous exploration.** The model sees a masked, structured page observation and proposes one action from a closed set (`navigate`, `click`, `double_click`, `fill`, `press`, `history`, `set_viewport`, `check`, `suspect`, `note`, `skip`, `finish`). Every action is reviewed in code before execution.
2. **Independent verification.** Playwright checks built strictly from requirements run in fresh browser sessions without seeing what the AI did. Every failing check captures screenshot evidence for trust-gate verification.
3. **Reconciliation & bounded reinvestigation.** Agreements settle immediately; disagreements enter a budgeted reinvestigation queue that tries a free deterministic replay before spending on the model.
4. **Evidence-backed defect registry.** Confirmed defects carry preconditions, verified steps, expected vs actual results, severity, discovery attribution, before/after screenshots, and automated reproduction scripts. Unreproduced failures stay *suspected*.
5. **Reporting integrity.** Every finding recorded during exploration and reinvestigation is forwarded to the report or accounted for explicitly. Any missing finding triggers a top-level `REPORT INCOMPLETE` banner.

Also included: [guided regression mode](REGRESSION-MODE.md) (attended sign-in with an HTTP/GraphQL write guard), free accessibility and responsive audits on every new page state (`axe-core`, keyboard walk, layout, contrast, target-size rules), and a ground-truth evaluator isolated by [architecture guardrail tests](tests/unit/architecture.test.ts). Details: [ARCHITECTURE.md](ARCHITECTURE.md), [HYBRID-VERIFICATION.md](HYBRID-VERIFICATION.md).

---

## Quality Model & Reporting (V2.2)

Version 2.2 adds a risk-based evaluation layer for the agent itself ([QUALITY.md](QUALITY.md)):

- **Risk-weighted evaluation:** Configurable severity weights (Critical 10, High 5, Medium 2, Low 1), risk-weighted detection, weighted precision, incorrect passes on critical workflows, duplicates, and cost per *accepted* defect alongside original V2.1 recall/precision.
- **Benchmark vs live metrics kept strictly apart:** On unfamiliar apps without a known defect list, recall and missed-defect counts are never computed; the UI renders *Unavailable* instead of zero.
- **Trust gates (`Passed`, `Failed`, `Inconclusive`, `Not applicable`):** Any failed critical gate blocks an overall pass regardless of aggregate score. Every verdict carries an explicit notice that **agent reliability is not release approval**.
- **Defect lifecycle:** Derived from immutable evidence plus append-only human review logs (`reviews.jsonl`): *AI-discovered*, *Deterministically discovered*, *Reproduced and verified*, *Awaiting human review*, *Human-accepted*, *Rejected*, *Duplicate*, *Inconclusive*.
- **6 export formats:** Defect, full-execution, and executive reports in **HTML, Markdown, JSON, and PDF**, plus **Jira-compatible CSV** (with formula-injection neutralization) and runnable Playwright reproduction scripts.
- **Offline replay:** `node scripts/replay-offline.ts` re-scores stored runs with zero browser launch, zero model calls, and zero spend. Replays are labelled and never count as new discoveries.

---

## Safety & Spend Guardrails

- **Origin & redirect allow-list enforced in code:** Only operator-authorized origins (`AUTHORIZED_TARGETS`) can be visited. Hop-by-hop redirect inspection runs on both document navigations and HTTP(S) sub-resources; `data:`/`blob:` document navigations, off-scope path prefixes, pop-ups, service workers, and unauthorized WebSockets are blocked. **Only test applications you own or have written permission to test.**
- **No shell or filesystem access for the model:** Only typed browser actions. Destructive controls (including keyboard activation and long labels) and form submissions (`Enter` and submit buttons) can be refused per run.
- **Untrusted page boundary:** Page text is wrapped as untrusted data (`<untrusted_page_observation>`) and tested against planted prompt-injection strings.
- **End-to-end credential redaction:** Real credentials exist only in server memory and are injected via `{{username}}`/`{{password}}` placeholders inside the executor. Passwords and substring/contenteditable matches are masked in screenshots, and `Redactor` masks raw, URL-encoded, and base64 secrets plus API keys, `Bearer`/`Basic` headers, `Cookie` headers, JWTs, and sensitive query parameters across logs and every export route.
- **Loopback-only API:** Binds to `127.0.0.1`, enforces `Host` (421) and `Origin` (403) checks, JSON-only writes (415), 256 KB body limits (413), strict CSP, and path-traversal guards.
- **Fail-closed spend ledger:** Live mode is off by default and requires `LIVE_MODE_ENABLED=1`, `ANTHROPIC_API_KEY`, `LIVE_VERIFIED_FUNDS_USD`, `LIVE_AGGREGATE_CAP_USD`, and a positive run budget. Worst-case cost is reserved before every call under a lockfile; corrupt ledgers fail closed instead of resetting spend, 5xx/timeout calls stay counted as `unknown-charged`, and a blocked live run is never silently replaced by the deterministic harness.

See [SECURITY.md](SECURITY.md) and [COST-OPTIMIZATION.md](COST-OPTIMIZATION.md).

---

## Quick Start (Free, No API Key)

Requires **Node.js 24+** (`.nvmrc` uses Node 26). Chromium (~400 MB) downloads once.

```bash
git clone https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent.git
cd ai-exploratory-qa-agent
npm ci
npx playwright install chromium
npm run build
npm start
```

Open <http://127.0.0.1:4300>, select **New test execution → Demo store · full (120 steps)**, and press **Start test execution**. The built-in deterministic harness (`$0`, no AI) exercises the bundled demo store (7 seeded defects), replays failures, and populates **Overview**, **Defects**, **Coverage**, **Cost analytics**, and **Execution history**. An unedited sample report is in [docs/sample-bug-report.md](docs/sample-bug-report.md).

To run independent Playwright verification without an API key, start the store with defects enabled (`DEMO_DEFECTS=all npm start`) and run in a second terminal:

```bash
TEST_USERNAME=shopper TEST_PASSWORD=demo-pass-123 npm run hybrid -- verify --target http://127.0.0.1:4310 --requirements docs/demo-store-requirements.md
```

### Optional: Live Claude Mode

```bash
cp .env.example .env     # set LIVE_MODE_ENABLED=1, ANTHROPIC_API_KEY, LIVE_VERIFIED_FUNDS_USD, LIVE_AGGREGATE_CAP_USD
npm run live:check       # verifies readiness and remaining cap without spending anything
```

Platform notes and Windows troubleshooting are in [INSTALLATION.md](INSTALLATION.md).

---

## AI Assistant Integration (MCP Server & Skill)

This repository ships a standards-compliant **Model Context Protocol (MCP) Server** (`scripts/mcp-server.ts`, supporting JSON-RPC 2.0 `stdio` and loopback-only `streamable-http` with zero extra runtime dependencies) plus an installable **[SKILL.md](SKILL.md)** and **[.mcp.json](.mcp.json)**:

- **7 exposed MCP tools:** `explore_webapp`, `verify_hybrid`, `get_execution_summary`, `list_executions`, `export_report`, `generate_reproduction_script`, and `get_dashboard_url`.
- **Same code-enforced safety:** Every MCP call enforces `AUTHORIZED_TARGETS`, redirect inspection, credential redaction, and the fail-closed `UsageLedger` (`LIVE_MODE_ENABLED=0` by default).
- **Execution-scoped dashboard deep-links:** Runs return `http://127.0.0.1:4300/?execution=<run|hybrid>:<uuid>#overview` so any AI assistant can hand you a clickable link straight to that execution.

```bash
npm run mcp          # stdio transport (Antigravity, Gemini CLI, Claude Code, Cursor, VS Code)
npm run mcp:http     # loopback Streamable HTTP on http://127.0.0.1:4350/mcp
```

Full copy-paste configs for **Google Antigravity, Gemini CLI, Claude Code / Desktop, OpenAI Codex CLI / ChatGPT, GitHub Copilot (VS Code), and Cursor / Windsurf**: [docs/AI_INTEGRATIONS.md](docs/AI_INTEGRATIONS.md).

---

## Benchmark & Engineering Journey

The agent was evaluated on **Ponto Coffee**, a 40-defect external benchmark application published by [Rodrigo Nobrega](https://github.com/rodrinobrega/agent-qa-experiment) with three prompt-only baselines. This repository does **not** include that application, its defect list, or its raw results.

| Stage | Average score (of 40) | Cost per run | What changed |
|---|---|---|---|
| V1 (hybrid, two runs) | 12.5 | \$3.44 | First hybrid execution, scored against the answer key afterwards |
| V2.1 report as delivered (three runs) | 17.7 | \$1.46 | Evidence-based oracles, audits, cheaper runs; report silently dropped findings |
| V2.1 after reporting correction | **26.2** (65.4%) | \$1.46 | Same runs rebuilt offline: all 125 recorded AI observations accounted for |
| V2.2 live runs (120-step cap, two runs) | **29.3** (30.0 / 28.5) | \$2.77 | Higher step allowance (96–119 steps used); scored against the known key |

**Read these numbers honestly:**

- **Retrospective, not blind:** The model never saw the answer key during any execution, but lessons from scoring V1 shaped V2/V2.1 detectors. Without post-V1 detectors, the same reports score ~16/40.
- **Small samples & unestablished generalisation:** Three V2.1 runs (replayed offline for 26.2) and two V2.2 live runs. Independent generalisation to an unfamiliar application has not yet been shown.
- **Critical defects remain the weak spot:** Neither of the two Critical seeded defects was found in full in any run.
- **Prompt-only baseline comparison:** In the researcher's runs (different model and setup), a plain checklist prompt averaged 30.3 in ~3.5 minutes for ~\$0.81 — ahead of this agent. This project prioritizes structured, reproducible, auditable verification rather than claiming superiority over prompts or human testers.

Full tables, demo-store results (27 deterministic runs at 100% precision/recall; live Claude runs at 85.7% recall / 100% precision), and offline replay tables: [BENCHMARK-RESULTS.md](BENCHMARK-RESULTS.md).

---

## Testing & Verification

| Layer | Tool | Coverage |
|---|---|---|
| Unit | Vitest | 28 files · **387 tests** (oracles, invariants, money math, audits, policy, redaction, fail-closed budget ledger, quality engine, reports, MCP server, architecture boundaries) |
| API | Vitest | 4 files · **34 tests** (routes, Zod validation, `Host`/`Origin`/path-traversal guards, blocked live mode, PDF/HTML/MD/JSON/CSV exports) |
| Integration | Vitest + Chromium | 8 files · **61 tests** (faulty & clean lab pages, independent verification, hybrid reconciliation, reinvestigation, guided regression) |
| End-to-End | Playwright + `axe-core` | 3 specs · **37 tests** (full dashboard workflows, 0 serious/critical WCAG 2.0/2.1 AA violations across all views, 0px overflow at 375px phone and 820px tablet) |

```bash
npm run lint && npm run typecheck
npm test                           # unit + integration + API
npm run build && npm run test:e2e
node scripts/replay-offline.ts     # re-score stored benchmark results offline
npm run bench -- --quick --repeats 1
npm run scan:secrets
```

CI runs the full verification suite with live mode disabled and no API key.

---

## Companion Project — Full-Stack AI Quality Engineering Suite

This repository pairs with **Syed's API Quality & Perf Agent** (Python + Google ADK + Schemathesis + Grafana `k6` + `oasdiff` + Playwright API) using the same dark obsidian-navy dashboard design and deterministic-verdict philosophy:

| Layer | Agent | Focus |
|---|---|---|
| **Frontend / Browser Exploratory QA** | **Syed's Exploratory QA Agent** *(this repo)* | Autonomous browser exploration, deterministic state/money/layout oracles, `axe-core` accessibility & keyboard audits, fresh-session replay, hybrid Playwright reconciliation, risk-weighted trust gates, and Universal MCP Server + Skill. |
| **Backend & API Quality / Performance** | **Syed's API Quality & Perf Agent** | OpenAPI discovery, OWASP API security, contract fuzzing (`Schemathesis`), load/spike/stress (`Grafana k6`), breaking-change & parity testing (`oasdiff`), OpenTelemetry span correlation, Zero-AI Playwright API regressions, and Universal MCP Server. |

---

## Known Limitations, Roadmap & Contributing

Short summary: small samples, one non-blind external benchmark, local single-user architecture, English-only heuristics, and emulated mobile viewports. Full details: [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md) and [ROADMAP.md](ROADMAP.md). Issues and pull requests are welcome ([CONTRIBUTING.md](CONTRIBUTING.md)); report vulnerabilities privately per [SECURITY.md](SECURITY.md).

---

## Author & Acknowledgements

Created by **Syed Haider Zaidi** — QA strategy, architecture decisions, benchmark design, and evaluation, built with substantial AI coding assistance and verified against recorded runs and automated tests. The Ponto Coffee benchmark and prompt-only baselines are by Rodrigo Nobrega ([agent-qa-experiment](https://github.com/rodrinobrega/agent-qa-experiment)); the bundled demo store and SauceDemo are used as test targets only.

Commit hashes and tags mentioned in benchmark documents refer to private development history not included in public releases.

Licensed under the [MIT License](LICENSE).
