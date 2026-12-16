import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import type { OutcomeAssessment } from '../oracles/outcome.ts';
import type { PageState } from '../oracles/state.ts';

/**
 * Automated accessibility checks: axe-core plus a few rules axe does not cover
 * (a placeholder used as the only label, errors a screen reader is not told
 * about). Automated scanning finds a subset of WCAG failures; a clean result
 * is never reported as compliance.
 */

export interface A11yIssue {
  rule: string;
  source: 'axe' | 'custom' | 'keyboard';
  impact: 'critical' | 'serious' | 'moderate' | 'minor';
  help: string;
  wcag: string[];
  /** Up to five example elements. */
  targets: string[];
  /** How many elements share this problem. */
  count: number;
  url: string;
  viewport: string;
}

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
/** Rules that mostly flag page structure conventions rather than barriers. */
const QUIET = ['region', 'landmark-unique', 'landmark-complementary-is-top-level'];

export async function runAxe(page: Page, viewport: string): Promise<{ issues: A11yIssue[]; error?: string }> {
  try {
    // Legacy mode runs inside the page. The default mode opens a helper tab to merge
    // frame results, and the session's popup guard closes every new tab by design.
    const res = await new AxeBuilder({ page }).withTags(TAGS).disableRules(QUIET).setLegacyMode(true).analyze();
    const issues = res.violations.map((v) => ({
      rule: v.id,
      source: 'axe' as const,
      impact: (v.impact ?? 'moderate') as A11yIssue['impact'],
      help: v.help,
      wcag: v.tags.filter((t) => /^wcag\d{3,4}$/.test(t)).map((t) => t.replace(/^wcag(\d)(\d)(\d+)$/, '$1.$2.$3')),
      targets: v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')} ${n.html.replace(/\s*data-qa-[a-z]+="[^"]*"/g, '').replace(/\s+/g, ' ').slice(0, 120)}`),
      count: v.nodes.length,
      url: res.url,
      viewport,
    }));
    return { issues };
  } catch (err) {
    // A page's content security policy can refuse the injected script; that is not a pass.
    return { issues: [], error: `axe-core could not run: ${(err as Error).message.split('\n')[0]}` };
  }
}

/** Fields whose only name is their placeholder, which disappears as soon as the user types. */
export function placeholderOnlyLabels(state: PageState, viewport: string): A11yIssue[] {
  const fields = state.fields.filter((f) => !f.labelled && f.placeholder && !['submit', 'button', 'hidden', 'checkbox', 'radio'].includes(f.type));
  if (!fields.length) return [];
  return [
    {
      rule: 'placeholder-as-label',
      source: 'custom',
      impact: 'serious',
      help: 'Form fields need a visible label; a placeholder disappears while typing',
      wcag: ['3.3.2', '1.3.1'],
      targets: fields.slice(0, 5).map((f) => `${f.tag}[placeholder="${f.placeholder}"]`),
      count: fields.length,
      url: state.url,
      viewport,
    },
  ];
}

/** A refusal shown only as plain text: sighted users see it, screen-reader users are not told. */
export function unannouncedErrors(after: PageState, outcome: OutcomeAssessment, viewport: string): A11yIssue[] {
  if (outcome.verdict !== 'rejected') return [];
  const announced = after.blocks.some((b) => (b.kind === 'alert' || b.kind === 'status') && b.text) || after.fields.some((f) => f.ariaInvalid || f.describedBy);
  const nativeOnly = outcome.rejection.every((r) => r.startsWith('Browser validation'));
  if (announced || nativeOnly) return [];
  return [
    {
      rule: 'error-not-announced',
      source: 'custom',
      impact: 'serious',
      help: 'Error messages should be exposed to assistive technology (role="alert", a live region, or aria-invalid with aria-describedby)',
      wcag: ['3.3.1', '4.1.3'],
      targets: outcome.rejection.slice(0, 3),
      count: outcome.rejection.length,
      url: after.url,
      viewport,
    },
  ];
}

/** Repeated violations (one per product card, say) collapse to one issue per rule and page shape. */
export function mergeA11y(issues: A11yIssue[]): A11yIssue[] {
  const byKey = new Map<string, A11yIssue>();
  for (const i of issues) {
    const k = `${i.rule}|${i.source}`;
    const had = byKey.get(k);
    if (!had) {
      byKey.set(k, { ...i, targets: [...i.targets] });
      continue;
    }
    for (const t of i.targets) if (had.targets.length < 5 && !had.targets.includes(t)) had.targets.push(t);
    had.count = Math.max(had.count, i.count);
    if (!had.viewport.split(', ').includes(i.viewport)) had.viewport += `, ${i.viewport}`;
    if (!had.url.split(' | ').includes(i.url) && had.url.split(' | ').length < 3) had.url += ` | ${i.url}`;
  }
  return [...byKey.values()];
}
