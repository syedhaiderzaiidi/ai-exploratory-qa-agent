import type { AgentAction, ObservedElement, RunConfig } from '../shared/schemas.ts';

/**
 * Target authorization. The server operator decides which origins may ever be
 * tested (AUTHORIZED_TARGETS). A run may only target one of those origins and
 * the browser may only load resources from the run's own origin.
 */
export const DEFAULT_AUTHORIZED_TARGETS = ['http://127.0.0.1:4310', 'http://localhost:4310'];
export const SAUCEDEMO_ORIGIN = 'https://www.saucedemo.com';

export function authorizedTargetsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const list = new Set(
    (env.AUTHORIZED_TARGETS ?? DEFAULT_AUTHORIZED_TARGETS.join(','))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(normalizeOrigin),
  );
  if (env.ALLOW_SAUCEDEMO === '1') list.add(SAUCEDEMO_ORIGIN);
  return [...list];
}

export function normalizeOrigin(url: string): string {
  return new URL(url).origin;
}

export class TargetPolicy {
  readonly origin: string;
  readonly pathPrefixes: string[];
  readonly allowFormSubmission: boolean;
  private readonly resourceOrigins: string[];

  /** `resourceOrigins`: other hosts the page may fetch from (its API, its CDN). Never navigation targets. */
  constructor(config: Pick<RunConfig, 'targetUrl' | 'scope'>, authorizedTargets: string[], resourceOrigins: string[] = []) {
    const origin = normalizeOrigin(config.targetUrl);
    if (!authorizedTargets.map(normalizeOrigin).includes(origin)) {
      throw new PolicyError(`Target ${origin} is not in the operator's authorized target list.`);
    }
    this.origin = origin;
    this.pathPrefixes = config.scope.pathPrefixes;
    this.allowFormSubmission = config.scope.allowFormSubmission;
    this.resourceOrigins = resourceOrigins.map(normalizeOrigin);
  }

  /** A script, XHR, image or socket: the run's origin or a listed resource origin. */
  isResourceAllowed(url: string): boolean {
    if (this.isRequestAllowed(url)) return true;
    try {
      return this.resourceOrigins.includes(new URL(url).origin);
    } catch {
      return false;
    }
  }

  /** Any resource (document, script, XHR, image) the browser may load. */
  isRequestAllowed(url: string): boolean {
    if (url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') return true;
    try {
      return new URL(url).origin === this.origin;
    } catch {
      return false;
    }
  }

  /** A document or iframe navigation: refuses data:/blob: URLs and off-origin hosts. */
  isDocumentRequestAllowed(url: string): boolean {
    if (url === 'about:blank') return true;
    if (url.startsWith('data:') || url.startsWith('blob:')) return false;
    try {
      return new URL(url).origin === this.origin;
    } catch {
      return false;
    }
  }

  /** A page the agent may navigate to (origin plus optional path scope). */
  isNavigationAllowed(url: string): boolean {
    if (url.startsWith('data:') || url.startsWith('blob:')) return false;
    let u: URL;
    try {
      u = new URL(url, this.origin);
    } catch {
      return false;
    }
    if (u.origin !== this.origin) return false;
    if (this.pathPrefixes.length === 0) return true;
    return this.pathPrefixes.some((p) => {
      const normalized = p.endsWith('/') && p.length > 1 ? p.slice(0, -1) : p;
      return normalized === '/' || u.pathname === normalized || u.pathname.startsWith(`${normalized}/`);
    });
  }

  resolve(url: string): string {
    return new URL(url, this.origin).toString();
  }
}

export class PolicyError extends Error {
  override name = 'PolicyError';
}

/**
 * Words that indicate destructive or irreversible operations. Clicking such
 * controls is refused unless the target is the local demo store.
 */
const DESTRUCTIVE = /\b(delete|erase|destroy|deactivate|close account|unsubscribe|transfer|wire|pay now|purchase|refund|drop)\b/i;
const SUBMITS = /\b(submit|place order|finish|confirm|send|save)\b/i;

export interface ActionVerdict {
  allowed: boolean;
  reason?: string;
}

export function reviewAction(
  action: AgentAction,
  element: ObservedElement | undefined,
  policy: TargetPolicy,
  isLocalDemo: boolean,
): ActionVerdict {
  switch (action.type) {
    case 'navigate': {
      if (!policy.isNavigationAllowed(action.url)) {
        return { allowed: false, reason: `Navigation outside the authorized scope was refused: ${safeUrl(action.url)}` };
      }
      return { allowed: true };
    }
    case 'click':
    case 'double_click':
    case 'fill': {
      if (!element) return { allowed: false, reason: `Unknown element reference ${action.ref}.` };
      if (element.disabled) return { allowed: false, reason: `Element ${action.ref} is disabled.` };
      if (action.type === 'click' || action.type === 'double_click') {
        if (element.href && !policy.isNavigationAllowed(element.href)) {
          return { allowed: false, reason: `Link leaves the authorized scope: ${safeUrl(element.href)}` };
        }
        if (!isLocalDemo && DESTRUCTIVE.test(element.name)) {
          return { allowed: false, reason: `Potentially destructive control "${element.name}" refused on a non-sandbox target.` };
        }
        if (!policy.allowFormSubmission && SUBMITS.test(element.name)) {
          return { allowed: false, reason: 'Form submission is disabled in this run scope.' };
        }
      }
      return { allowed: true };
    }
    case 'press': {
      if (action.key === 'Enter' && !policy.allowFormSubmission) {
        return { allowed: false, reason: 'Form submission is disabled in this run scope.' };
      }
      if (!isLocalDemo && element && (action.key === 'Enter' || action.key === 'Space') && DESTRUCTIVE.test(element.name)) {
        return { allowed: false, reason: `Potentially destructive control "${element.name}" refused on a non-sandbox target.` };
      }
      return { allowed: true };
    }
    case 'set_viewport': {
      if (action.width < 320 || action.width > 1920 || action.height < 480 || action.height > 1440) {
        return { allowed: false, reason: 'Viewport outside the supported range.' };
      }
      return { allowed: true };
    }
    default:
      return { allowed: true };
  }
}

function safeUrl(url: string): string {
  return url.length > 120 ? `${url.slice(0, 117)}...` : url;
}
