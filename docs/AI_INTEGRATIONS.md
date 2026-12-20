# Connecting to Mainstream AI Assistants (MCP & Agent Skill)

This repository ships both a standards-compliant **Model Context Protocol (MCP) Server** (`scripts/mcp-server.ts`, supporting JSON-RPC 2.0 protocol `2025-03-26` over `stdio` and loopback-only `streamable-http` with zero extra dependencies) and a cross-agent **[`SKILL.md`](../SKILL.md)**, so any mainstream AI assistant can autonomously run exploratory browser testing, independent hybrid Playwright verification, sanitized report exports, zero-AI reproduction script generation, and return an **execution-scoped dashboard URL** (`http://127.0.0.1:4300/?execution=<run|hybrid>:<uuid>#overview`).

---

## Exposed MCP Tools

| Tool | What It Does |
|---|---|
| `explore_webapp` | Runs autonomous exploratory browser testing against an authorized `targetUrl` using Playwright + deterministic functional, layout, keyboard, and `axe-core` oracles with fresh-session replay. Accepts `requirements`, plain-English `objectives`, and optional `gherkin`. |
| `verify_hybrid` | Runs the hybrid verification pipeline (`verify`, `explore`, `hybrid`, `reconcile`, or `investigate`), reconciling AI exploration with independent Playwright requirement checks. |
| `get_execution_summary` | Returns the V2.2 quality assessment (agent-reliability trust gates, risk-weighted metrics, coverage, defect records, and dashboard URL) for a stored `executionKey` (defaults to the latest execution). |
| `list_executions` | Lists recent stored runs and hybrid verifications with trust verdicts, defect counts, cost, and deep-linked dashboard URLs. |
| `export_report` | Exports credential-redacted `executive`, `execution`, `defect`, or `jira` reports in `markdown`, `json`, `html`, `csv`, or `pdf` format. |
| `generate_reproduction_script` | Compiles a specific `defectId` from a stored execution into a standalone zero-AI Playwright TypeScript reproduction test (or manual procedure). |
| `get_dashboard_url` | Ensures the loopback dashboard (`127.0.0.1:4300`) is running and returns a direct (optionally execution-scoped) URL along with `authorizedTargets` and `liveMode` readiness. |

> **Security & Spend Enforcement:** Every MCP tool executes through the same code-enforced `AUTHORIZED_TARGETS` allow-list, hop-by-hop redirect guard, credential `Redactor`, and fail-closed `UsageLedger` as the HTTP control plane. Default configuration runs in free deterministic mode (`LIVE_MODE_ENABLED=0`).

---

## Prerequisites

1. **Node.js 24+** (`node -v`).
2. Dependencies and built dashboard bundle:
   ```bash
   npm ci
   npx playwright install chromium
   npm run build
   ```
3. Optional: start the bundled demo store (`npm run demo-store`) if you want a local target at `http://127.0.0.1:4310` (or `npm start` to run both dashboard + demo store together).

---

## Platform Setup Guides

Replace `/ABS/PATH/TO/ai-exploratory-qa-agent` with your cloned repository path.

### 1. Google Antigravity
Add to your Antigravity MCP config (`mcp_config.json`) or install [`SKILL.md`](../SKILL.md) in your skills directory:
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

### 2. Google Gemini CLI (`~/.gemini/settings.json`)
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

### 3. Anthropic Claude Code & Claude Desktop
- **Claude Code:** Automatically detects [`.mcp.json`](../.mcp.json) at the repository root, or register globally:
  ```bash
  claude mcp add ai-exploratory-qa-agent -- node /ABS/PATH/TO/ai-exploratory-qa-agent/scripts/mcp-server.ts
  ```
- **Claude Desktop (`claude_desktop_config.json`):** Use the same `mcpServers` JSON block shown above.

### 4. OpenAI ChatGPT & OpenAI Codex CLI
- **OpenAI Codex CLI (`~/.codex/config.toml`):**
  ```toml
  [mcp_servers.ai_exploratory_qa_agent]
  command = "node"
  args = ["scripts/mcp-server.ts"]
  cwd = "/ABS/PATH/TO/ai-exploratory-qa-agent"

  [mcp_servers.ai_exploratory_qa_agent.env]
  LIVE_MODE_ENABLED = "0"
  AUTHORIZED_TARGETS = "http://127.0.0.1:4310,http://localhost:4310"
  ```
- **ChatGPT (Custom MCP Connector via Streamable HTTP):**
  Start the MCP server in loopback Streamable HTTP mode:
  ```bash
  npm run mcp:http
  # equivalent to: node scripts/mcp-server.ts --transport streamable-http --host 127.0.0.1 --port 4350
  ```
  Connect your MCP client to `http://127.0.0.1:4350/mcp` (health endpoint at `http://127.0.0.1:4350/health`). The HTTP server binds strictly to loopback and validates the `Host` header (`421` on unexpected hosts).

### 5. GitHub Copilot (VS Code `.vscode/mcp.json`)
```json
{
  "servers": {
    "ai-exploratory-qa-agent": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/scripts/mcp-server.ts"],
      "env": {
        "LIVE_MODE_ENABLED": "0",
        "AUTHORIZED_TARGETS": "http://127.0.0.1:4310,http://localhost:4310"
      }
    }
  }
}
```

### 6. Cursor (`.cursor/mcp.json`) & Windsurf
Cursor and Windsurf read the exact same `mcpServers` JSON format as Antigravity and Claude:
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

---

## Example Prompts Users Can Type in Any AI Chat

- *"Explore `http://127.0.0.1:4310`, focus on checkout totals, coupon math, and keyboard accessibility, and give me the dashboard link."*
- *"Run independent Playwright verification (`verify_hybrid` in `verify` mode) against `http://127.0.0.1:4310` and summarize the V2.2 trust verdict."*
- *"List my recent exploratory QA runs and open the latest execution in the dashboard."*
- *"Export a Jira CSV and an Executive Markdown report for the latest run, and generate a Playwright reproduction test for defect `D-1e19c95d`."*
