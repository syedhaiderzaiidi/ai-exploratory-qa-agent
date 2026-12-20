/**
 * CLI entrypoint for Syed's Exploratory QA Agent MCP Server.
 *
 *   node scripts/mcp-server.ts                                               # stdio (default)
 *   node scripts/mcp-server.ts --transport streamable-http --port 4350       # loopback HTTP (/mcp)
 */
import { parseArgs } from 'node:util';
import { createMcpServer } from '../src/mcp/server.ts';

const { values } = parseArgs({
  options: {
    transport: { type: 'string', default: 'stdio' },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '4350' },
  },
});

const mcp = createMcpServer();

if (values.transport === 'streamable-http') {
  const host = values.host === 'localhost' || values.host === '::1' ? values.host : '127.0.0.1';
  const port = Number(values.port || 4350);
  const server = mcp.createHttpServer();
  server.listen(port, host, () => {
    console.error(`[mcp] Syed's Exploratory QA Agent MCP listening on http://${host}:${port}/mcp`);
  });
} else {
  mcp.startStdio();
}
