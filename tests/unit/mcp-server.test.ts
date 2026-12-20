import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HybridStore } from '../../src/agent/hybrid/store.ts';
import { RunStore } from '../../src/agent/store.ts';
import { createMcpServer, MCP_PROTOCOL_VERSION, MCP_TOOLS } from '../../src/mcp/server.ts';
import { TRUST_SCOPE_NOTICE } from '../../src/quality/gates.ts';
import { finding, hybrid, run } from '../support/quality-fixtures.ts';

function requestHttp(port: number, opts: { method: string; path: string; host?: string; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: opts.path,
        method: opts.method,
        headers: {
          Host: opts.host ?? `127.0.0.1:${port}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(opts.body) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

describe('MCP server (Syed Exploratory QA Agent)', () => {
  let tmpDir: string;
  let testEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'qa-mcp-test-'));
    testEnv = {
      AUTHORIZED_TARGETS: 'http://127.0.0.1:4310,http://localhost:4310',
      LIVE_MODE_ENABLED: '0',
      TEST_PASSWORD: 'super-secret-demo-password',
    };
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const makeServer = () =>
    createMcpServer({
      dataDir: tmpDir,
      env: testEnv,
      dashboardPort: 4300,
      ensureDashboard: async () => ({ ready: true, started: false, url: 'http://127.0.0.1:4300/' }),
      pdf: async (html) => Buffer.from(`%PDF-stub:${html.length}`),
    });

  it('implements JSON-RPC 2.0 initialize, ping, notifications, tools/list, and error codes', async () => {
    const mcp = makeServer();

    const init = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'ai-exploratory-qa-agent', title: "Syed's Exploratory QA Agent" },
    });

    expect(await mcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'ping' })).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    expect(await mcp.handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();

    const list = await mcp.handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const listed = ((list?.result as { tools: typeof MCP_TOOLS } | undefined)?.tools ?? []).map((t) => t.name);
    expect(listed).toEqual([
      'explore_webapp',
      'verify_hybrid',
      'get_execution_summary',
      'list_executions',
      'export_report',
      'generate_reproduction_script',
      'get_dashboard_url',
    ]);

    const missingMethod = await mcp.handleRpc({ jsonrpc: '2.0', id: 4, method: 'unknown/method' });
    expect(missingMethod?.error?.code).toBe(-32601);

    const missingName = await mcp.handleRpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: {} });
    expect(missingName?.error?.code).toBe(-32602);

    const unknownTool = await mcp.callTool('does_not_exist', {});
    expect(unknownTool.isError).toBe(true);
    expect(unknownTool.content[0]?.text).toContain('Unknown tool');
  });

  it('returns execution-scoped dashboard URLs, authorized targets, and blocked live status', async () => {
    const mcp = makeServer();
    const res = await mcp.callTool('get_dashboard_url', {
      executionKey: 'run:11111111-1111-4111-8111-111111111111',
      view: 'defects',
      launch: false,
    });
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toMatchObject({
      dashboardUrl: 'http://127.0.0.1:4300/?execution=run%3A11111111-1111-4111-8111-111111111111#defects',
      dashboardReady: true,
      authorizedTargets: ['http://127.0.0.1:4310', 'http://localhost:4310'],
      liveMode: { available: false },
    });
  });

  it('lists stored executions and summarizes both runs and hybrid reports with trust scope notice', async () => {
    const runStore = new RunStore(tmpDir);
    const hybridStore = new HybridStore(tmpDir);
    await runStore.save(run());
    await hybridStore.save(hybrid());

    const mcp = makeServer();

    const listRes = await mcp.callTool('list_executions', { limit: 10 });
    expect(listRes.isError).toBeUndefined();
    const listData = listRes.structuredContent as { total: number; executions: Array<{ executionKey: string; dashboardUrl: string }> };
    expect(listData.total).toBe(2);
    expect(listData.executions[0]?.executionKey).toBe('hybrid:44444444-4444-4444-8444-444444444444');
    expect(listData.executions[0]?.dashboardUrl).toContain('?execution=hybrid%3A44444444-4444-4444-8444-444444444444#overview');

    const latestRes = await mcp.callTool('get_execution_summary', {});
    expect(latestRes.structuredContent).toMatchObject({
      executionKey: 'hybrid:44444444-4444-4444-8444-444444444444',
      trust: { notice: TRUST_SCOPE_NOTICE },
      metrics: { defectsTotal: 1 },
    });

    const runRes = await mcp.callTool('get_execution_summary', { executionKey: 'run:11111111-1111-4111-8111-111111111111' });
    expect(runRes.structuredContent).toMatchObject({
      executionKey: 'run:11111111-1111-4111-8111-111111111111',
      kind: 'run',
      dashboardUrl: 'http://127.0.0.1:4300/?execution=run%3A11111111-1111-4111-8111-111111111111#overview',
    });
  });

  it('exports redacted executive markdown, Jira CSV, defect JSON to disk, and PDF', async () => {
    const runStore = new RunStore(tmpDir);
    await runStore.save(
      run({}, [finding({ description: 'Leaked test password super-secret-demo-password in message.' })]),
    );
    const mcp = makeServer();
    const key = 'run:11111111-1111-4111-8111-111111111111';

    const execMd = await mcp.callTool('export_report', { executionKey: key, reportType: 'executive', format: 'markdown' });
    expect(execMd.isError).toBeUndefined();
    const mdPayload = execMd.structuredContent as { format: string; content: string };
    expect(mdPayload.format).toBe('md');
    expect(mdPayload.content).toContain(TRUST_SCOPE_NOTICE);
    expect(mdPayload.content).not.toContain('super-secret-demo-password');

    const jira = await mcp.callTool('export_report', { executionKey: key, reportType: 'jira', format: 'csv' });
    const jiraPayload = jira.structuredContent as { format: string; content: string };
    expect(jiraPayload.format).toBe('csv');
    expect(jiraPayload.content).toContain('Summary');
    expect(jiraPayload.content).not.toContain('super-secret-demo-password');

    const defectJson = await mcp.callTool('export_report', {
      executionKey: key,
      reportType: 'defect',
      format: 'json',
      defectId: 'F-001',
      saveToDisk: true,
    });
    const defectPayload = defectJson.structuredContent as { savedPath: string; content: string };
    expect(defectPayload.savedPath).toBeTruthy();
    expect(existsSync(defectPayload.savedPath)).toBe(true);
    expect(await readFile(defectPayload.savedPath, 'utf8')).not.toContain('super-secret-demo-password');

    const pdf = await mcp.callTool('export_report', { executionKey: key, reportType: 'execution', format: 'pdf' });
    const pdfPayload = pdf.structuredContent as { format: string; savedPath: string; content?: string };
    expect(pdfPayload.format).toBe('pdf');
    expect(pdfPayload.content).toBeUndefined();
    expect(existsSync(pdfPayload.savedPath)).toBe(true);

    const badDefect = await mcp.callTool('export_report', { executionKey: key, reportType: 'defect', format: 'markdown' });
    expect(badDefect.isError).toBe(true);
  });

  it('generates zero-AI reproduction scripts for stored defects', async () => {
    const runStore = new RunStore(tmpDir);
    const hybridStore = new HybridStore(tmpDir);
    await runStore.save(run());
    await hybridStore.save(hybrid());
    const mcp = makeServer();

    const manual = await mcp.callTool('generate_reproduction_script', {
      executionKey: 'run:11111111-1111-4111-8111-111111111111',
      defectId: 'F-001',
    });
    expect(manual.isError).toBeUndefined();
    const manualPayload = manual.structuredContent as { defectId: string; kind: string; script: string };
    expect(manualPayload.defectId).toBe('F-001');
    expect(manualPayload.kind).toBe('manual');
    expect(manualPayload.script).toContain('REQ-CART-02');

    const automated = await mcp.callTool('generate_reproduction_script', {
      executionKey: 'hybrid:44444444-4444-4444-8444-444444444444',
      defectId: 'D-aaaa1111',
    });
    expect(automated.isError).toBeUndefined();
    const autoPayload = automated.structuredContent as { defectId: string; kind: string; language: string; suggestedFile: string; script: string };
    expect(autoPayload.defectId).toBe('D-aaaa1111');
    expect(autoPayload.kind).toBe('automated');
    expect(autoPayload.language).toBe('typescript');
    expect(autoPayload.suggestedFile).toContain('.spec.ts');
    expect(autoPayload.script).toContain('runCheck');
  });

  it('enforces origin allow-list and fail-closed live mode without substituting mock', async () => {
    const mcp = makeServer();

    const blockedOrigin = await mcp.callTool('explore_webapp', { targetUrl: 'https://unauthorized.example/' });
    expect(blockedOrigin.isError).toBe(true);
    expect(blockedOrigin.content[0]?.text).toContain('AUTHORIZED_TARGETS');

    const blockedLive = await mcp.callTool('explore_webapp', {
      targetUrl: 'http://127.0.0.1:4310/',
      provider: 'anthropic',
      budgetUsd: 1,
    });
    expect(blockedLive.isError).toBe(true);
    expect(blockedLive.content[0]?.text).toContain('Live mode is unavailable');
    expect(blockedLive.content[0]?.text).toContain('no mock result was substituted');

    const missingTarget = await mcp.callTool('verify_hybrid', { mode: 'verify' });
    expect(missingTarget.isError).toBe(true);
    expect(missingTarget.content[0]?.text).toContain('requires targetUrl');

    const blockedHybridOrigin = await mcp.callTool('verify_hybrid', { mode: 'verify', targetUrl: 'https://unauthorized.example/' });
    expect(blockedHybridOrigin.isError).toBe(true);
    expect(blockedHybridOrigin.content[0]?.text).toContain('AUTHORIZED_TARGETS');
  });

  it('serves newline-delimited JSON-RPC over stdio transport', async () => {
    const mcp = makeServer();
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (c) => chunks.push(c.toString('utf8')));

    const rl = mcp.startStdio(input, output);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.write('not-valid-json\n');
    input.end();

    await new Promise<void>((resolve) => rl.once('close', () => setTimeout(resolve, 25)));
    const lines = chunks
      .join('')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: number | null; result?: { protocolVersion?: string }; error?: { code: number } });
    expect(lines).toHaveLength(2);
    expect(lines[0]?.id).toBe(10);
    expect(lines[0]?.result?.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(lines[1]?.error?.code).toBe(-32700);
  });

  it('serves loopback-only Streamable HTTP transport and rejects unexpected Host headers', async () => {
    const mcp = makeServer();
    const server = mcp.createHttpServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const health = await requestHttp(port, { method: 'GET', path: '/health' });
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body)).toMatchObject({ ok: true, server: { name: 'ai-exploratory-qa-agent' } });

      const init = await requestHttp(port, {
        method: 'POST',
        path: '/mcp',
        body: JSON.stringify({ jsonrpc: '2.0', id: 'h1', method: 'initialize' }),
      });
      expect(init.status).toBe(200);
      expect(JSON.parse(init.body)).toMatchObject({ jsonrpc: '2.0', id: 'h1', result: { protocolVersion: MCP_PROTOCOL_VERSION } });

      const notify = await requestHttp(port, {
        method: 'POST',
        path: '/mcp',
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      expect(notify.status).toBe(202);

      const badHost = await requestHttp(port, { method: 'GET', path: '/health', host: 'evil.example:4350' });
      expect(badHost.status).toBe(421);

      const badJson = await requestHttp(port, { method: 'POST', path: '/mcp', body: '{bad' });
      expect(badJson.status).toBe(400);

      const notFound = await requestHttp(port, { method: 'GET', path: '/mcp' });
      expect(notFound.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
