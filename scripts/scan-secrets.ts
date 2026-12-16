/**
 * Pre-publication scan for credentials and personal identifiers.
 *
 *   node scripts/scan-secrets.ts            scans tracked + untracked, non-ignored files
 *   node scripts/scan-secrets.ts --staged   scans only staged files
 *
 * Extra private terms (for example your own name or machine paths) can be listed one
 * per line in private/scan-terms.txt. That folder is git-ignored, so the terms are
 * checked without being published. Exit code 1 when anything is found.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';

const staged = process.argv.includes('--staged');
const files = execFileSync('git', staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR'] : ['ls-files', '-co', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);

interface Rule {
  name: string;
  re: RegExp;
  allow?: (match: string) => boolean;
}

const ALLOWED_EMAIL = /@(example\.(com|org|test)|anthropic\.com|users\.noreply\.github\.com)$|^noreply@/i;

const rules: Rule[] = [
  { name: 'Anthropic API key', re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: 'GitHub token', re: /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'Bearer token', re: /Bearer\s+[A-Za-z0-9._~+/-]{24,}/g },
  { name: 'Assigned secret', re: /\b(ANTHROPIC_API_KEY|API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*['"]?[A-Za-z0-9_-]{16,}/g },
  { name: 'Windows user path', re: /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s'"`]+/g, allow: (m) => /Users[\\/]+(you|user|runner|<[^>]+>)$/i.test(m) },
  { name: 'macOS/Linux home path', re: /\/(Users|home)\/[a-z][\w.-]+/g, allow: (m) => /\/(you|user|runner|node)$/i.test(m) },
  { name: 'Email address', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, allow: (m) => ALLOWED_EMAIL.test(m) },
];

const privateTermsFile = 'private/scan-terms.txt';
if (existsSync(privateTermsFile)) {
  const terms = readFileSync(privateTermsFile, 'utf8')
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => t && !t.startsWith('#'));
  for (const t of terms) rules.push({ name: 'Private term', re: new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') });
}

const SKIP = /(^|\/)(package-lock\.json|node_modules\/)|\.(png|jpe?g|gif|webp|ico|woff2?)$/i;
let hits = 0;
for (const file of files) {
  if (SKIP.test(file) || !existsSync(file) || statSync(file).size > 2_000_000) continue;
  if (file === 'scripts/scan-secrets.ts') continue; // contains the patterns themselves
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const rule of rules) {
      for (const m of line.matchAll(rule.re)) {
        if (rule.allow?.(m[0])) continue;
        hits++;
        // Never print the matched value itself.
        console.log(`${file}:${i + 1}  ${rule.name}`);
      }
    }
  });
}
console.log(hits ? `\n${hits} potential issue(s) in ${files.length} files.` : `No credentials or personal identifiers found in ${files.length} files.`);
process.exit(hits ? 1 : 0);
