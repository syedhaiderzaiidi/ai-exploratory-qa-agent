# AI Exploratory QA Agent

[![CI](https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2024-339933.svg)](.nvmrc)
[![Status](https://img.shields.io/badge/status-research%20prototype-orange.svg)](#status)

An exploratory-testing assistant that reads business requirements, drives a real browser with Playwright, and reports defects **backed by evidence**. A language model proposes what to try; deterministic code decides what passed or failed, replays every failure in a fresh browser session, and checks that every finding the AI recorded reaches the final report.

![Defect dashboard showing a confirmed, reproduced cart-total defect with expected and actual values and a screenshot](docs/screenshots/05-defects.png)

## Status

**Research prototype, version 2.2.** It is a local, single-user tool. It has been measured against one external benchmark application and one self-built demo store, with small samples. It is **not production-ready**, does not replace human QA engineers, and has not yet been shown to generalise to applications nobody has tuned it for. See [Known limitations](KNOWN-LIMITATIONS.md) and [Benchmark results](BENCHMARK-RESULTS.md).

## The problem

Scripted tests only check what someone thought to write down. Asking a language model to "test this site" finds more, but its reports mix real defects with guesses, cannot be reproduced, and cost money every run. This project tries a middle path: let the model explore, but never let it declare a verdict. Evidence and a second, independent run of Playwright checks do that.

## Quick start (free, no API key)

Requires Node.js 24 or later. Chromium (about 400 MB) is downloaded once.

```bash
git clone https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent.git
cd ai-exploratory-qa-agent
npm ci
npx playwright install chromium
npm run build
npm start
```

Open <http://127.0.0.1:4300>, choose **Demo store · full (120 steps)** and press **Start test execution**. The built-in rule-based harness (labelled "no AI", $0) tests a small demo shop that has seven seeded defects. When it finishes, open **Defects** for reproduced findings with screenshots, or export a Markdown, JSON or HTML report. An unedited sample is in [docs/sample-bug-report.md](docs/sample-bug-report.md).

To try the Playwright verification and reconciliation without an API key, serve the store with its defects on (`DEMO_DEFECTS=all npm start`) and, in a second terminal, run the checks with the demo store's test account (the store's own, not a real one):

```bash
TEST_USERNAME=shopper TEST_PASSWORD=demo-pass-123 npm run hybrid -- verify --target http://127.0.0.1:4310 --requirements docs/demo-store-requirements.md
```

The **Hybrid verification** tab shows each mode and whether it can spend API credit.

![Hybrid verification tab listing the execution modes, with a badge saying which ones can consume API credit](docs/screenshots/09-hybrid-report.png)

Platform notes and troubleshooting are in [INSTALLATION.md](INSTALLATION.md).

## How it works

```mermaid
flowchart LR
  REQ[Requirements] --> AI["1. AI exploration<br/>proposes one typed action at a time"]
  REQ --> PW["2. Playwright verification<br/>independent checks, fresh sessions"]
  AI -->|findings, written once| REC[3. Reconciliation]
  PW -->|results, written once| REC
  REC -->|disagreements only| INV[4. Bounded reinvestigation<br/>free replay first]
  INV --> REG[Defect registry]
  REC --> REG
  REG --> LED{{"5. Accounting check<br/>recorded = shown + listed + missing"}}
  LED --> OUT[Dashboard · Markdown · HTML · JSON]
  POL[Policy: allow-list, no destructive actions] -.-> AI
  POL -.-> PW
```

1. **Autonomous exploration.** The model sees a masked, structured view of the page and proposes one action from a closed set (click, fill, press, navigate, check, suspect, note). Every action is reviewed by code before it runs.
2. **Independent verification.** Playwright checks built from the same requirements run without seeing anything the AI did.
3. **Reconciliation.** Agreement is settled. Disagreement goes to a bounded reinvestigation that tries a free replay before spending on the model.
4. **Evidence-based reporting.** Each defect states expected and actual results, steps, severity, how it was discovered and validated, and a screenshot. Failures that do not reproduce stay *suspected*.
5. **Reporting integrity.** Every finding the AI recorded is forwarded to the report or explained. The report states how many were recorded, shown and missing, and starts with `REPORT INCOMPLETE` if one is lost. This was added after a benchmark showed an earlier report silently dropping findings; see [the journey](#benchmark-and-engineering-journey).

Also included: [guided regression mode](REGRESSION-MODE.md) (replays a written case list with attended sign-in and a write guard), free accessibility and responsive audits on every new page state (axe-core, a keyboard walk, layout, contrast and target-size rules at desktop and phone widths), and a separate evaluator that scores the agent against hidden ground truth. Details: [ARCHITECTURE.md](ARCHITECTURE.md), [HYBRID-VERIFICATION.md](HYBRID-VERIFICATION.md).

## Quality model and dashboard (V2.2)

Version 2.2 adds a risk-based way to judge the agent itself. See [QUALITY.md](QUALITY.md).

- **Risk-weighted evaluation.** Severity weights (Critical 10, High 5, Medium 2, Low 1; configurable), risk-weighted detection, weighted precision, incorrect passes on critical workflows, duplicates, cost per *accepted* defect. The original recall and precision figures are kept.
- **Benchmark metrics are kept apart from live metrics.** For an application without a known defect list, recall and "missed defects" are not calculated; the dashboard says *Unavailable* instead.
- **Trust gates** (Passed, Failed, Inconclusive, Not applicable). A failed critical gate prevents an overall pass whatever the scores. The verdict describes the agent's reliability, **not whether an application can be released**.
- **Defect lifecycle.** AI-discovered, deterministically discovered, reproduced and verified, awaiting review, human-accepted, rejected, duplicate, inconclusive. AI confidence is never treated as proof.
- **Dashboard.** Overview, execution history with comparison and trends, defect management, coverage and cost analytics.
- **Reports.** Defect, full-execution and executive reports as HTML, Markdown, JSON and PDF, plus a Jira-compatible CSV, with reproduction scripts and credential redaction.
- **Offline replay** of stored results (`node scripts/replay-offline.ts`), with no model call and no cost. A replay is labelled and never counts as a new discovery.

![Overview of one execution: trust gates, risk-weighted figures, severity and coverage charts](docs/v2.2/screenshots/after-overview.png)

## Safety

- **Authorization is enforced in code.** The agent can only visit origins on an allow-list (the local demo store by default). Redirects, sub-requests, new tabs and WebSockets outside it are blocked. **Only test applications you own or have written permission to test.**
- No shell or file access: only typed browser actions. Destructive controls and form submission can be refused per run.
- Page content is treated as untrusted data; tests include a planted prompt-injection string.
- Credentials are placeholders before any model sees page data and are masked in screenshots and reports.
- The server binds to loopback, checks `Host` and `Origin`, and has no user accounts. Do not expose it to a network.
- Live AI is off by default and needs an explicit key, verified funds, a per-run budget and a lifetime cap. A blocked live run is never silently replaced by the harness.

See [SECURITY.md](SECURITY.md).

## Cost and tokens

Live runs are metered: the worst case is reserved before each request, spend is written to a local ledger, and a run stops at its budget. Prompt caching, compact observations, repeat refusal and a gate that settles Playwright-reproduced failures without AI cut input tokens by about 54% in an offline measurement ([COST-OPTIMIZATION.md](COST-OPTIMIZATION.md)). In the Ponto benchmark below, one hybrid execution cost about $1.46 and took about 22 minutes.

## Optional: live Claude

```bash
cp .env.example .env     # then set LIVE_MODE_ENABLED=1, ANTHROPIC_API_KEY, LIVE_VERIFIED_FUNDS_USD
npm run live:check       # reports what is blocking live mode, without spending anything
```

Live runs spend your own Anthropic credits. Read the safety section first, and start with a small budget.

## Benchmark and engineering journey

The agent was measured on **Ponto Coffee**, a 40-defect benchmark application published by [Rodrigo Nobrega](https://github.com/rodrinobrega/agent-qa-experiment), who also published three prompt-only baselines. This repository does **not** include that application, its defect list or its results.

| Stage | Average score (of 40) | Cost per run | What changed |
|---|---|---|---|
| V1 (hybrid, two runs) | 12.5 | $3.44 | First hybrid execution, scored against the answer key afterwards |
| V2.1 report as delivered (three runs) | 17.7 | $1.46 | Evidence-based oracles, audits, cheaper runs; but the report dropped findings |
| V2.1 after the reporting correction | **26.2** (65.4%) | $1.46 | Same runs, rebuilt offline: all 125 recorded AI observations accounted for |

Score = fully detected defects + 0.5 × partly detected. For the corrected report: 73.8% combined weighted detection across the three runs, about 94% weighted precision and about 77% weighted F1, 22.2 minutes per run. Average cost per run is about 57% lower than V1.

**Read these numbers carefully.**

- It is a **retrospective** benchmark. The model never had access to the answer key during any execution, but lessons from scoring V1 shaped V2 and V2.1, and some detectors resemble seeded defects. Without the detectors added after V1 the same reports score about 16.
- The reporting correction was evaluated by **offline replay** of the three recorded runs; the agent did not find more defects, the report stopped hiding them.
- The sample is small (three runs). **Independent generalisation has not been established.**
- Detection score is not overall accuracy.
- **Critical defects remain the weak spot**: neither of the two was found fully in any run.
- Published comparisons used other models and set-ups: on the same scoring, the researcher's plain checklist prompt averaged 30.3 in about 3.5 minutes for about $0.81, ahead of this agent. This is a tool for structured, auditable reports, not a claim of superiority over prompts or people.

Full tables, limits and the demo-store benchmark: [BENCHMARK-RESULTS.md](BENCHMARK-RESULTS.md).

## Testing

| Layer | Tool | Scope |
|---|---|---|
| Unit | Vitest | Oracles, invariants, money maths, audits, policy, redaction, reporting integrity |
| Integration | Vitest + Chromium | Faulty and correct lab pages through the real runner |
| API | Vitest | Routes, validation, host and origin checks, blocked live mode |
| End to end | Playwright + axe-core | Dashboard flows, keyboard access, accessibility scans |

```bash
npm run lint && npm run typecheck
npm test                           # unit + integration + API
npm run build && npm run test:e2e
node scripts/replay-offline.ts     # re-score stored benchmark results, offline
npm run bench -- --quick --repeats 1
npm run scan:secrets
```

CI runs all of this with live mode off and no API key.

## Known limitations and roadmap

Short version: small samples, one external benchmark that is no longer blind, a local single-user tool, English-only pages, accessibility limited to axe-core and a keyboard walk. Details in [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md); planned work in [ROADMAP.md](ROADMAP.md).

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Author and acknowledgements

Created by **Syed Haider Zaidi**: QA strategy, architecture decisions, benchmark design and evaluation. The code was written with substantial help from Claude (Anthropic) under that direction; every claim above was checked against recorded runs and tests. The Ponto Coffee benchmark and baseline prompts are by Rodrigo Nobrega ([agent-qa-experiment](https://github.com/rodrinobrega/agent-qa-experiment)); the demo store and SauceDemo are used as test targets only.

Commit hashes and tags mentioned in the benchmark documents refer to the author's private development history, which is not part of this repository.

Licensed under the [MIT License](LICENSE).
