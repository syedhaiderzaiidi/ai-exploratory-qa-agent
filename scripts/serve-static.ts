/**
 * Serve one built directory on loopback, and nothing else. Used to host an
 * application under test without exposing its repository to the browser.
 *
 *   node scripts/serve-static.ts <distDir> [--port 4520]
 *
 * GET and HEAD only. Dotfiles, source maps and anything that resolves outside
 * the directory are answered with 404. Extension-less paths fall back to
 * index.html so client-side routes survive a reload.
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '4520' } } });
if (!positionals[0]) throw new Error('Usage: node scripts/serve-static.ts <distDir> [--port 4520]');
const root = await realpath(path.resolve(positionals[0]));
const index = path.join(root, 'index.html');
await stat(index);

/** The file to send for a request path, or undefined for 404. */
async function resolveFile(requestPath: string): Promise<string | undefined> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return undefined;
  }
  const parts = decoded.split(/[/\\]+/).filter(Boolean);
  if (parts.some((p) => p.startsWith('.') || p.includes(':') || p.includes('\0')) || /\.map$/i.test(decoded)) return undefined;
  if (parts.length === 0) return index;
  try {
    const file = await realpath(path.join(root, ...parts));
    const inside = path.relative(root, file);
    if (inside.startsWith('..') || path.isAbsolute(inside)) return undefined;
    return (await stat(file)).isFile() ? file : undefined;
  } catch {
    return path.extname(decoded) ? undefined : index;
  }
}

const server = http.createServer((req, res) => {
  void (async () => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host ?? '')) return void res.writeHead(421).end();
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    // The raw path is used on purpose: URL parsing would normalise ".." away before the checks.
    const file = await resolveFile((req.url ?? '/').split(/[?#]/)[0]!);
    if (!file) return void res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(file).pipe(res);
  })().catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

server.listen(Number(values.port), '127.0.0.1', () => console.log(`Serving ${root} on http://127.0.0.1:${values.port} (loopback only)`));
