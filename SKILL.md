---
name: ai-exploratory-qa-agent
description: Autonomous, evidence-backed AI Exploratory Web QA Agent with Playwright execution, deterministic functional/accessibility (axe-core)/keyboard/responsive oracles, fresh-session failure replay, hybrid Playwright reconciliation, and risk-weighted V2.2 trust gates. Use when testing authorized web apps, running exploratory or hybrid verification, inspecting defects/coverage, exporting sanitized reports, generating Playwright reproduction scripts, or opening a run-scoped QA dashboard.
---

# Syed's Exploratory QA Agent Skill

Use this skill when the user asks you to explore, verify, audit, or inspect a web application and present an evidence-backed defect summary, Playwright reproduction script, sanitized export, or execution-scoped dashboard link.

## Safety Rules (Always Enforce)
1. **Only test explicitly authorized origins:** Every browser navigation and sub-resource redirect is checked in code against `AUTHORIZED_TARGETS` (default local demo store `http://127.0.0.1:4310,http://localhost:4310`). Never test third-party or production applications without explicit authorization.
2. **Deterministic verdicts, never AI confidence:** Pass/fail verdicts come strictly from deterministic code oracles, state invariants, `axe-core`, and independent fresh-session Playwright checks. Never fabricate results, coverage, or defect counts.
3. **Fail-closed live spend caps:** Default mode is `provider: "deterministic"` (\$0, no API key). Live Claude runs (`provider: "anthropic"`) require `LIVE_MODE_ENABLED=1`, `ANTHROPIC_API_KEY`, `LIVE_VERIFIED_FUNDS_USD`, `LIVE_AGGREGATE_CAP_USD`, and a positive `budgetUsd`. If live mode is blocked, report the exact reason—never substitute mock results.
4. **Honest trust scope:** Always clarify that V2.2 trust gates evaluate **agent reliability**, not application release approval.
5. **Credential handling:** Pass test credentials only through the tool's `credentials` object (held in server memory and masked in screenshots and exports). Never echo passwords or API keys back to the user.

## Available MCP Tools (`ai-exploratory-qa-agent`)

| Tool | Purpose |
|---|---|
| `explore_webapp` | Runs autonomous browser exploration against an authorized `targetUrl` with Playwright + deterministic functional, layout, keyboard, and `axe-core` oracles plus fresh-session replay. Accepts `requirements`, plain-English `objectives`, and optional `gherkin`. Returns V2.2 trust verdict, defects, coverage, and a run-scoped `dashboardUrl` (`http://127.0.0.1:4300/?execution=run:<uuid>#overview`). |
| `verify_hybrid` | Runs the hybrid verification pipeline: independent deterministic Playwright checks (`verify`), AI exploration (`explore`), combined reconciliation + bounded reinvestigation (`hybrid`), offline reconciliation (`reconcile`), or targeted discrepancy investigation (`investigate`). Returns a run-scoped `dashboardUrl` (`http://127.0.0.1:4300/?execution=hybrid:<uuid>#overview`). |
| `get_execution_summary` | Returns the full V2.2 quality assessment (trust gates, risk-weighted metrics, coverage, top defect records, and `dashboardUrl`) for a stored `executionKey` (`run:<uuid>` or `hybrid:<uuid>`), defaulting to the latest execution. |
| `list_executions` | Lists recent stored exploratory runs and hybrid verifications with trust verdicts, defect totals, accepted counts, cost, and deep-linked dashboard URLs. |
| `export_report` | Exports a credential-redacted report (`executive`, `execution`, `defect`, or `jira`) in `markdown`, `json`, `html`, `csv`, or `pdf` format, optionally saving to `<DATA_DIR>/exports/`. |
| `generate_reproduction_script` | Generates a zero-AI Playwright TypeScript reproduction test (or manual step procedure) for a specific `defectId` inside a stored execution. |
| `get_dashboard_url` | Ensures the local loopback dashboard (`127.0.0.1:4300`) is reachable and returns a direct (optionally execution-scoped) URL along with `authorizedTargets` and `liveMode` status. |

## Standard Workflow ("Run this and give me a dashboard")

1. Check readiness or targets if unsure via `get_dashboard_url(launch=true)`.
2. Call `explore_webapp(targetUrl=..., objectives=..., provider="deterministic", launchDashboard=true)` — or `verify_hybrid(mode="verify", targetUrl=..., launchDashboard=true)` for independent deterministic Playwright checks against requirements.
3. Present the user with:
   - The **V2.2 Trust Verdict** (`Passed` / `Failed` / `Inconclusive` / `Not applicable`) with the explicit reminder that agent reliability is not release approval.
   - Exact **defect counts** (total, accepted, awaiting review), top findings with severity and discovery source, **coverage %**, and **cost (\$)**.
   - The direct clickable **Execution-Scoped Dashboard URL**: `http://127.0.0.1:4300/?execution=<executionKey>#overview`.
4. When asked for deliverables, call `export_report` (`executive` / `execution` / `defect` / `jira` in `markdown`, `json`, `html`, `csv`, or `pdf`) or `generate_reproduction_script` for a specific `defectId`.

## MCP Server Configuration (Antigravity / Gemini CLI / Claude Code / Cursor)

```json
{
  "mcpServers": {
    "ai-exploratory-qa-agent": {
      "command": "node",
      "args": ["scripts/mcp-server.ts"],
      "cwd": "/ABS/PATH/TO/ai-exploratory-qa-agent",
      "env": {
        "LIVE_MODE_ENABLED": "0",
        "AUTHORIZED_TARGETS": "http://127.0.0.1:4310,http://localhost:4310"
      }
    }
  }
}
```
