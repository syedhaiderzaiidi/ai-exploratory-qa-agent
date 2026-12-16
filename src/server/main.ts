import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createApp } from './app.ts';
import { authorizedTargetsFromEnv, DEFAULT_AUTHORIZED_TARGETS } from '../agent/policy.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function loadDotEnv() {
  const file = path.join(root, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function demoRequirementsText(): string {
  const doc = readFileSync(path.join(root, 'docs/demo-store-requirements.md'), 'utf8');
  return (/```text\n([\s\S]*?)```/.exec(doc.replace(/\r\n/g, '\n'))?.[1] ?? '').trim();
}

export async function startServer(port = Number(process.env.PORT || 4300)) {
  const app = createApp({
    dataDir: process.env.DATA_DIR || path.join(root, 'data'),
    authorizedTargets: authorizedTargetsFromEnv(),
    sandboxOrigins: process.env.SANDBOX_TARGETS ? process.env.SANDBOX_TARGETS.split(',').map((x) => x.trim()) : DEFAULT_AUTHORIZED_TARGETS,
    webDir: path.join(root, 'dist/web'),
    devOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
    demoRequirements: demoRequirementsText(),
  });
  const url = await app.listen(port);
  console.log(`Dashboard and API on ${url} (loopback only)`);
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadDotEnv();
  const app = await startServer();
  const stop = () => void app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
