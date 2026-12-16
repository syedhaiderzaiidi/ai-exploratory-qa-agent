/**
 * Check whether live mode is ready, without making an API call and without
 * printing the key or any part of it.
 *
 *   npm run live:check
 */
import { ledgerFromEnv } from '../src/agent/budget.ts';
import { liveStatus } from '../src/agent/providers/anthropic.ts';

try {
  process.loadEnvFile('.env');
} catch {
  console.log('No .env file found (copy .env.example to .env).');
}

const dataDir = process.env.DATA_DIR || 'data';
const ledger = ledgerFromEnv(dataDir);
const status = liveStatus(process.env, ledger);
const key = process.env.ANTHROPIC_API_KEY ?? '';

console.log(`Live mode enabled:      ${process.env.LIVE_MODE_ENABLED === '1' ? 'yes' : 'no'}`);
console.log(`API key present:        ${key ? 'yes' : 'no'}`);
console.log(`API key format:         ${!key ? 'n/a' : /^sk-ant-[a-z]{2,8}\d{0,3}-[A-Za-z0-9_-]{20,}$/.test(key.trim()) ? 'looks like an Anthropic key' : 'unexpected format (check for quotes, spaces or a different credential)'}`);
console.log(`Model:                  ${status.model}`);
console.log(`Verified funds (USD):   ${Number(process.env.LIVE_VERIFIED_FUNDS_USD ?? 0)}`);
console.log(`Spent so far (USD):     ${ledger.actualUsd().toFixed(4)} actual, ${ledger.committedUsd().toFixed(4)} committed (ledger in ${dataDir}/)`);
console.log(`Remaining allowance:    ${status.remainingAggregateUsd.toFixed(2)}`);
console.log(status.available ? '\nLive mode is READY. No request has been made.' : `\nLive mode is BLOCKED:\n${status.reasons.map((r) => `  - ${r}`).join('\n')}`);
