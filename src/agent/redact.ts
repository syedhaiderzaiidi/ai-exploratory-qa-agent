/**
 * Credential masking. Every string that leaves the browser (observations,
 * console messages, network URLs, report fields) passes through a Redactor
 * before it is stored, shown, or sent to a model provider.
 */
export const REDACTED = '[REDACTED]';

const GENERIC_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g, // Anthropic keys
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, // GitHub tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access keys
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWTs
  /((?:Set-)?Cookie:\s*)[^\r\n]+/gi,
  /([?&](?:password|passwd|pwd|token|access_token|api_key|apikey|secret|session|sid)=)[^&#\s]+/gi,
];

export class Redactor {
  private readonly secrets: string[];

  private readonly patterns: RegExp[];

  constructor(secrets: Array<string | undefined>, extraPatterns: RegExp[] = []) {
    this.patterns = [...GENERIC_PATTERNS, ...extraPatterns];
    const expanded = new Set<string>();
    for (const s of secrets) {
      if (!s || s.length < 3) continue;
      expanded.add(s);
      const encoded = encodeURIComponent(s);
      if (encoded !== s && encoded.length >= 3) expanded.add(encoded);
      const b64 = Buffer.from(s, 'utf8').toString('base64');
      if (b64.length >= 6) expanded.add(b64);
    }
    // Longest first so overlapping secrets are fully masked.
    this.secrets = [...expanded].sort((a, b) => b.length - a.length);
  }

  text(input: string): string {
    let out = input;
    for (const s of this.secrets) out = out.split(s).join(REDACTED);
    for (const re of this.patterns) {
      out = out.replace(re, (match, prefix?: string) =>
        typeof prefix === 'string' && match.startsWith(prefix) ? `${prefix}${REDACTED}` : REDACTED,
      );
    }
    return out;
  }

  /** Deep-redact any JSON-serializable value. */
  value<T>(input: T): T {
    if (typeof input === 'string') return this.text(input) as T;
    if (Array.isArray(input)) return input.map((v) => this.value(v)) as T;
    if (input && typeof input === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) out[k] = this.value(v);
      return out as T;
    }
    return input;
  }

  isSecret(value: string): boolean {
    return this.secrets.includes(value);
  }
}

/** Placeholders a provider may use instead of seeing real credentials. */
export const CREDENTIAL_PLACEHOLDERS = { username: '{{username}}', password: '{{password}}' } as const;

export function substituteCredentials(value: string, creds?: { username: string; password: string }): string {
  if (!creds) return value;
  return value.split(CREDENTIAL_PLACEHOLDERS.username).join(creds.username).split(CREDENTIAL_PLACEHOLDERS.password).join(creds.password);
}
