import type { ObservedElement } from '../../shared/schemas.ts';
import type { RegressionConfig, RequestRule } from './config.ts';

/**
 * What a guided run may send and press. Reads pass; anything that could change
 * data or reach another person is refused unless the operator listed it.
 */

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Never pressed, whatever the configuration says. */
const NEVER = /\b(sign ?out|log ?out|delete|destroy|erase|deactivate|close account|invest|wire|transfer|pay now|purchase|refund|unsubscribe|send)\b/i;
/** Changes data or reaches another person: needs a per-case allowlist entry. */
const WRITE_LIKE = /\b(invite|share|email|message|request|add|create|save|submit|confirm|update|edit|archive|publish|post|approve|reject|accept|import|export|download|upload|remove from|move to|commit|follow|subscribe)\b/i;
const LOGOUT_URL = /\/(log-?out|sign-?out)(\/|$|\?)/i;

export interface BlockedRequest {
  method: string;
  url: string;
  reason: string;
  caseId: string;
  ignored: boolean;
}

export function urlMatches(pattern: string, url: string, targetOrigin: string): boolean {
  let subject: string;
  try {
    const u = new URL(url);
    subject = `${u.origin}${u.pathname}`;
  } catch {
    return false;
  }
  const full = pattern.startsWith('/') ? `${targetOrigin}${pattern}` : pattern;
  const re = new RegExp(`^${full.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(subject);
}

export function isGraphqlQuery(body: string | null): boolean {
  try {
    const parsed = JSON.parse(body ?? '') as unknown;
    const operations = Array.isArray(parsed) ? parsed : [parsed];
    return (
      operations.length > 0 &&
      operations.every((o) => {
        const query = (o as { query?: unknown }).query;
        // A persisted query has no text to inspect, so it cannot be shown to be a read.
        return typeof query === 'string' && !/\b(mutation|subscription)\b/.test(query.replace(/#[^\n]*/g, ''));
      })
    );
  } catch {
    return false;
  }
}

export class RegressionGuard {
  caseId = 'setup';
  /** Once set (rate limit, site block), nothing more leaves the browser. */
  halted: string | undefined;
  readonly blocked: BlockedRequest[] = [];
  private readonly config: RegressionConfig;
  private readonly origin: string;

  constructor(config: RegressionConfig) {
    this.config = config;
    this.origin = new URL(config.targetUrl).origin;
  }

  private matches(rule: RequestRule, method: string, url: string, body: string | null) {
    return rule.method === method && urlMatches(rule.url, url, this.origin) && (!rule.graphqlQueriesOnly || isGraphqlQuery(body));
  }

  /** Returns why a request is refused, or null to let it go. */
  review(request: { method: string; url: string; body: string | null }): string | null {
    const { method, url, body } = request;
    let reason: string | null = null;
    let ignored = false;
    if (this.halted) reason = `run halted: ${this.halted}`;
    else if (LOGOUT_URL.test(url)) reason = 'sign-out is never allowed';
    else if (READ_METHODS.has(method)) {
      try {
        const u = new URL(url);
        const gql = u.searchParams.get('query');
        if (gql && /\b(mutation|subscription)\b/.test(gql.replace(/#[^\n]*/g, ''))) {
          reason = 'GraphQL mutation over GET is refused';
        }
      } catch {
        /* ignore malformed URL */
      }
    } else {
      if (this.config.ignoreRequests.some((p) => urlMatches(p, url, this.origin))) {
        reason = 'ignored by configuration';
        ignored = true;
      } else if (this.config.allowRequests.some((r) => this.matches(r, method, url, body))) return null;
      else if (!this.config.readOnly && this.config.allowWrites.some((r) => r.case === this.caseId && this.matches(r, method, url, body))) return null;
      else reason = this.config.readOnly ? 'read-only mode' : 'not allowlisted for this case';
    }
    if (reason) {
      let shown = url;
      try {
        const u = new URL(url);
        shown = `${u.origin}${u.pathname}`;
      } catch {
        /* keep as is */
      }
      this.blocked.push({ method, url: shown.slice(0, 200), reason, caseId: this.caseId, ignored });
    }
    return reason;
  }

  /** Returns why a control may not be pressed, or null. */
  reviewControl(element: ObservedElement): string | null {
    const name = element.name.trim();
    // Destructive actions are always refused, regardless of label length.
    if (NEVER.test(name)) return `"${name}" is never pressed by the regression runner.`;
    // Long names are record text (a row, a card), not a short write command.
    if (name.length > 40) return null;
    if (!WRITE_LIKE.test(name)) return null;
    const listed = this.config.allowActions.some((a) => a.case === this.caseId && a.name.toLowerCase() === name.toLowerCase());
    if (listed && !this.config.readOnly) return null;
    return this.config.readOnly ? `"${name}" may change data; refused in read-only mode.` : `"${name}" may change data; it is not in allowActions for ${this.caseId}.`;
  }
}
