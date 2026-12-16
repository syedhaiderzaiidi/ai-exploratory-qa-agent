# Installation

## Requirements

- Node.js 24 or later (`.nvmrc` pins 26, which runs the TypeScript sources directly)
- npm 10 or later
- About 400 MB of disk space for Chromium (installed by Playwright)
- No paid account is needed for the free demonstration

## Tested environments

| Environment | Status |
|---|---|
| Windows 10 Pro, Node 26 | Developed and tested here, including the dashboard and a fresh clone |
| Ubuntu (GitHub Actions `ubuntu-latest`, Node from `.nvmrc`) | Full CI: lint, type-check, unit, integration, API, build, end-to-end, quick benchmark, secret scan |
| macOS | **Not tested.** Nothing in the code is platform specific, but it has not been run |
| Other Linux distributions, WSL | Not tested; Playwright's Chromium needs its system libraries (`npx playwright install --with-deps chromium`) |

## Install

```bash
git clone https://github.com/syedhaiderzaiidi/ai-exploratory-qa-agent.git
cd ai-exploratory-qa-agent
npm ci
npx playwright install chromium     # on Linux, add --with-deps
npm run build
npm start
```

`npm start` runs the dashboard on <http://127.0.0.1:4300> and the demo store on <http://127.0.0.1:4310> (test account `shopper` / `demo-pass-123`, which exists only in the demo store).

## Free demonstration

1. Open the dashboard and choose **Demo store · full (120 steps)**, then **Start test execution**. This uses the rule-based harness, which is labelled "no AI" and costs nothing.
2. Open **Test results** and **Defects**. Export Markdown, JSON or HTML from the defect view.
3. Seeded defects are switched on with `DEMO_DEFECTS=all` (macOS/Linux) or `$env:DEMO_DEFECTS='all'` (PowerShell) before `npm start`. The agent is never told which are active.

Command line, without the dashboard:

```bash
npm run agent -- --steps 120 --defects all
TEST_USERNAME=shopper TEST_PASSWORD=demo-pass-123 npm run hybrid -- verify --target http://127.0.0.1:4310 --requirements docs/demo-store-requirements.md   # PowerShell: set $env:TEST_USERNAME / $env:TEST_PASSWORD first
```

## Configuration

Copy `.env.example` to `.env` (git-ignored). All settings are server-side; the browser never receives a key.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `DEMO_PORT` | `4300` / `4310` | Dashboard and demo store ports (bound to 127.0.0.1) |
| `AUTHORIZED_TARGETS` | local demo store | Comma-separated origins the agent may visit |
| `ALLOW_SAUCEDEMO` | `0` | Adds the public SauceDemo practice site to the allow-list |
| `DEMO_DEFECTS` | empty | `all` or comma-separated defect IDs for the store |
| `DATA_DIR` | `data` | Run reports, screenshots and the usage ledger |
| `LIVE_MODE_ENABLED` | `0` | Must be `1` for the live provider |
| `ANTHROPIC_API_KEY` | empty | Server-side API key for live mode |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Live model; must have a recorded price |
| `LIVE_VERIFIED_FUNDS_USD` | `0` | Funds you confirmed in the Anthropic Console. Must be set explicitly |
| `LIVE_AGGREGATE_CAP_USD` | `0` | Lifetime live-spend ceiling in USD, including earlier spend. Live mode stays blocked at 0 |

## Optional live Claude testing

Live mode starts only when all of these hold: `LIVE_MODE_ENABLED=1`, a key is set, verified funds are positive, the model has a recorded price, `LIVE_AGGREGATE_CAP_USD` is positive (no default), the run budget is positive and the worst-case reservation fits. Check what is missing without spending anything:

```bash
npm run live:check
```

Live runs spend your own credits. Only point the agent at applications you are authorized to test, by adding their origin to `AUTHORIZED_TARGETS`.

## Checking your install

```bash
npm run lint && npm run typecheck
npm test
npm run build && npm run test:e2e
```

## Troubleshooting

- **Port already in use:** set `PORT` and `DEMO_PORT` in `.env`.
- **Chromium missing or fails to launch on Linux:** `npx playwright install --with-deps chromium`.
- **Node too old:** the scripts run `.ts` files directly and need Node 24 or later.
- **The dashboard shows live mode blocked:** expected without a key; the harness still works.
