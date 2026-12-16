import type { Finding } from '../shared/schemas.ts';

/**
 * Structured de-duplication of findings.
 *
 * Two findings are the same defect when they describe the same behaviour family
 * on the same component and page with the same expected/actual shape — not when
 * their titles happen to look alike. The signature is built from:
 *  - behaviour family (invariant / check / audit rule, with numbers removed),
 *  - page path (query and fragment ids normalised),
 *  - the element or field involved,
 *  - the shape of expected vs actual (digits and quoted values removed).
 * Distinct defects that share a page or a component therefore stay separate;
 * repeats of one defect across steps, viewports or a model note collapse into
 * one finding with `occurrences` and `relatedFindings`.
 */

const RANK: Record<Finding['classification'], number> = {
  'confirmed-defect': 7,
  'accessibility-violation': 6,
  'suspected-defect': 5,
  'usability-concern': 4,
  'automation-failure': 3,
  'environment-issue': 2,
  'blocked-test': 1,
  observation: 1,
  inconclusive: 0,
};

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/["“”'‘’][^"“”'‘’]{0,80}["“”'‘’]/g, '<v>')
    .replace(/[-+]?\d[\d.,]*/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function pathKey(url: string): string {
  try {
    const u = new URL(url);
    const hash = u.hash.startsWith('#/') ? u.hash.split('?')[0]! : '';
    return (u.pathname + hash).replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/$/, '') || '/';
  } catch {
    return url;
  }
}

/** The behaviour signature used to recognise one defect seen several times. */
export function failureSignature(f: Finding): string {
  if (f.signature) {
    // Invariant and audit signatures already name the rule and element; add the page.
    const family = f.signature.split('|').slice(0, 3).join('|');
    return `${normalise(family)}@${pathKey(f.applicationUrl)}`;
  }
  const family = f.checkType ? `check:${f.checkType}:${f.requirementId ?? ''}` : `${f.discoverySource ?? 'other'}:${normalise(f.title).slice(0, 60)}`;
  return `${family}@${pathKey(f.applicationUrl)}|${normalise(f.expectedResult).slice(0, 80)}`;
}

/**
 * Merge findings that share a failure signature. The strongest classification
 * wins (a confirmed defect absorbs its suspected repeats); evidence from the
 * others is kept as related findings and an occurrence count.
 */
export function mergeDuplicates(findings: Finding[]): Finding[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const key = failureSignature(f);
    const g = groups.get(key);
    if (g) g.push(f);
    else groups.set(key, [f]);
  }
  const out: Finding[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(group[0]!);
      continue;
    }
    const sorted = [...group].sort((a, b) => (RANK[b.classification] ?? 0) - (RANK[a.classification] ?? 0));
    const keep = { ...sorted[0]! };
    const rest = sorted.slice(1);
    keep.occurrences = group.reduce((n, f) => n + (f.occurrences ?? 1), 0);
    keep.relatedFindings = [...new Set([...(keep.relatedFindings ?? []), ...rest.map((f) => f.id)])];
    const vps = new Set(group.flatMap((f) => (f.viewportName ?? '').split(', ').filter(Boolean)));
    if (vps.size) keep.viewportName = [...vps].join(', ');
    if (!keep.screenshot) keep.screenshot = rest.find((f) => f.screenshot)?.screenshot;
    out.push(keep);
  }
  // Keep the original order of first appearance.
  const order = new Map(findings.map((f, i) => [f.id, i]));
  return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}
