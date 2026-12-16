/**
 * Playwright MCP walkthrough of the dashboard.
 *
 *   npm run build && node scripts/mcp-walkthrough.ts
 *
 * Starts the demo store (seeded) and the dashboard on spare loopback ports, then
 * drives the dashboard through the Playwright MCP server (@playwright/mcp, stdio)
 * with a minimal JSON-RPC client: open the dashboard, pick the full demo preset,
 * start a run, wait for completion, open Defects. The browser is restricted to the
 * two local origins. A transcript is written to test-results/mcp-walkthrough/.
 *
 * This is a scripted MCP client, not a second coding agent. It uses the bundled
 * MCP server exactly as an MCP-capable assistant would.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from '@playwright/test';

const DASH_PORT = 4500;
const STORE_PORT = 4510;
const dash = `http://127.0.0.1:${DASH_PORT}`;
const store = `http://127.0.0.1:${STORE_PORT}`;
const outDir = path.join('test-results', 'mcp-walkthrough');
mkdirSync(outDir, { recursive: true });
const transcript: string[] = ['# Playwright MCP walkthrough', '', `Date: ${new Date().toISOString()}`, ''];
const log = (s: string) => {
  console.log(s);
  transcript.push(s);
};

async function waitForHttp(url: string, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class McpClient {
  private proc: ChildProcess;
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, (msg: { result?: unknown; error?: { message: string } }) => void>();

  constructor(proc: ChildProcess) {
    this.proc = proc;
    proc.stdout!.setEncoding('utf8');
    proc.stdout!.on('data', (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message: string } };
        if (msg.id !== undefined) this.pending.get(msg.id)?.(msg);
      }
    });
  }

  request<T = unknown>(method: string, params: unknown = {}, timeoutMs = 60_000): Promise<T> {
    const id = this.nextId++;
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`MCP ${method} timed out`)), timeoutMs);
      this.pending.set(id, (msg) => {
        clearTimeout(t);
        this.pending.delete(id);
        if (msg.error) reject(new Error(`MCP ${method}: ${msg.error.message}`));
        else resolve(msg.result as T);
      });
    });
  }

  notify(method: string, params: unknown = {}) {
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const res = await this.request<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>('tools/call', { name, arguments: args });
    const text = res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (res.isError) throw new Error(`${name} failed: ${text.slice(0, 400)}`);
    return text;
  }
}

function refFor(snapshot: string, role: string, name: string): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Prefix match: a tab's accessible name can carry a count ("Defects, 7 open").
  const m = new RegExp(`${role} "${esc}[^"]*"[^\\n]*\\[ref=([^\\]]+)\\]`).exec(snapshot);
  if (!m) throw new Error(`No ${role} "${name}" in snapshot`);
  return m[1]!;
}

const app = spawn(process.execPath, ['scripts/start.ts'], {
  env: {
    ...process.env,
    PORT: String(DASH_PORT),
    DEMO_PORT: String(STORE_PORT),
    DATA_DIR: path.join('test-results', 'mcp-walkthrough', 'data'),
    DEMO_DEFECTS: 'all',
    AUTHORIZED_TARGETS: store,
    SANDBOX_TARGETS: store,
    LIVE_MODE_ENABLED: '0',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});

const require = createRequire(import.meta.url);
const mcpCli = path.join(path.dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js');
const mcp = spawn(
  process.execPath,
  [mcpCli, '--headless', '--isolated', '--browser', 'chromium', '--executable-path', chromium.executablePath(), '--allowed-origins', `${dash};${store}`],
  { stdio: ['pipe', 'pipe', 'inherit'] },
);

let exitCode = 0;
try {
  await waitForHttp(`${dash}/api/health`);
  const client = new McpClient(mcp);
  const init = await client.request<{ serverInfo: { name: string; version: string } }>('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'qa-agent-walkthrough', version: '0.1.0' },
  });
  client.notify('notifications/initialized');
  log(`- Connected to MCP server ${init.serverInfo.name} ${init.serverInfo.version}`);
  const tools = await client.request<{ tools: Array<{ name: string }> }>('tools/list');
  log(`- ${tools.tools.length} tools available (${tools.tools.map((t) => t.name).filter((n) => /navigate|click|snapshot|wait/.test(n)).join(', ')} …)`);

  await client.tool('browser_navigate', { url: `${dash}/` });
  let snap = await client.tool('browser_snapshot');
  log(`- browser_navigate ${dash}/ → heading present: ${/heading "New test execution"/.test(snap)}`);

  await client.tool('browser_click', { element: 'Full demo preset', target: refFor(snap, 'button', 'Demo store · full (120 steps)') });
  snap = await client.tool('browser_snapshot');
  await client.tool('browser_click', { element: 'Start test execution', target: refFor(snap, 'button', 'Start test execution') });
  log('- browser_click "Demo store · full (120 steps)" then "Start test execution"');

  const end = Date.now() + 120_000;
  let status = 'running';
  while (Date.now() < end) {
    snap = await client.tool('browser_snapshot');
    const m = /Status[\s\S]{0,80}?\b(completed|failed|blocked|cancelled)\b/.exec(snap);
    if (m) {
      status = m[1]!;
      break;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  log(`- Live view polled with browser_snapshot → run status: ${status}`);
  if (status !== 'completed') throw new Error(`Run did not complete (status ${status})`);

  snap = await client.tool('browser_snapshot');
  await client.tool('browser_click', { element: 'Defects tab', target: refFor(snap, 'link', 'Defects') });
  snap = await client.tool('browser_snapshot');
  const confirmed = (snap.match(/Confirmed defect/gi) ?? []).length;
  log(`- Opened Defects view → "Confirmed defect" labels in snapshot: ${confirmed}`);
  const shot = await client.tool('browser_take_screenshot', { filename: path.join(outDir, 'defects.png').replaceAll('\\', '/'), scale: 'css' });
  log(`- browser_take_screenshot → ${shot.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.slice(0, 120)}`);
  if (confirmed === 0) throw new Error('No confirmed defects shown in the Defects view');
  log('');
  log('**Result: walkthrough passed.**');
} catch (err) {
  exitCode = 1;
  log(`\n**Result: walkthrough failed** — ${(err as Error).message}`);
} finally {
  writeFileSync(path.join(outDir, 'transcript.md'), transcript.join('\n') + '\n');
  mcp.kill();
  app.kill();
}
process.exit(exitCode);
