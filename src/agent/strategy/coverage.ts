import type { CheckResult, CheckType, Requirement, TestPlan } from '../../shared/schemas.ts';
import type { ViewportName } from './viewports.ts';

/**
 * What has actually been established, per requirement and viewport. A single
 * superficial assertion never makes a requirement "fully validated": that needs
 * strong evidence across more than one data variation or path, and a responsive
 * requirement is never covered by desktop testing alone.
 */

export type ExecStatus = 'untested' | 'visited' | 'interacted' | 'partially-validated' | 'fully-validated' | 'failed' | 'blocked' | 'inconclusive';
export type ValidationStrength = 'none' | 'weak' | 'moderate' | 'strong';

/** How much a passing or failing check of this type proves. */
export function strengthOf(checkType: CheckType, result?: Pick<CheckResult, 'status' | 'actual'>): ValidationStrength {
  switch (checkType) {
    case 'line_subtotals_consistent':
    case 'total_equals_sum':
    case 'order_total_matches_cart':
    case 'search_results_match':
    case 'list_order':
    case 'quantity_changed_by':
    case 'field_retains_value':
      return 'strong';
    case 'submission_accepted':
    case 'submission_rejected':
      // Strong only when the verdict rests on positive evidence (see the outcome oracle).
      return result && /^(Refused|Accepted|Contradictory):/.test(result.actual) ? 'strong' : 'weak';
    case 'action_had_effect':
    case 'no_horizontal_overflow':
    case 'no_layout_issues':
    case 'accessibility_scan':
      return 'moderate';
    case 'no_console_errors':
    case 'no_failed_requests':
      // A captured error is direct evidence of a fault; a clean log proves little.
      return result?.status === 'fail' ? 'moderate' : 'weak';
    case 'text_visible':
    case 'text_absent':
    case 'url_contains':
      return 'weak';
  }
}

const RANK: Record<ValidationStrength, number> = { none: 0, weak: 1, moderate: 2, strong: 3 };

export interface CoverageRow {
  requirementId: string;
  category: Requirement['category'];
  risk: 'high' | 'medium' | 'low';
  viewport: ViewportName;
  role: string;
  status: ExecStatus;
  strength: ValidationStrength;
  /** Data variations exercised: positive, negative, boundary, … (from the plan's techniques). */
  variations: string[];
  paths: string[];
  checks: number;
  passes: number;
  fails: number;
}

interface Cell {
  visited: boolean;
  interacted: boolean;
  blocked: boolean;
  results: Array<{ status: CheckResult['status']; strength: ValidationStrength; variation: string; path: string; checkType: string }>;
}

export class CoverageModel {
  private readonly cells = new Map<string, Cell>();
  private readonly reqs: Requirement[];
  private readonly risk = new Map<string, 'high' | 'medium' | 'low'>();
  private readonly technique = new Map<string, string>();
  readonly role: string;

  constructor(requirements: Requirement[], plan: TestPlan | undefined, role = 'default') {
    this.reqs = requirements;
    this.role = role;
    for (const item of plan?.items ?? []) {
      this.technique.set(item.id, item.technique);
      for (const r of item.requirementIds) {
        const had = this.risk.get(r);
        if (!had || (item.risk === 'high' && had !== 'high') || (item.risk === 'medium' && had === 'low')) this.risk.set(r, item.risk);
      }
    }
  }

  private cell(req: string, vp: ViewportName): Cell {
    const k = `${req}|${vp}`;
    let c = this.cells.get(k);
    if (!c) {
      c = { visited: false, interacted: false, blocked: false, results: [] };
      this.cells.set(k, c);
    }
    return c;
  }

  /** Pages seen count as "visited" for requirements of the same category. */
  visit(category: Requirement['category'] | 'any', vp: ViewportName) {
    for (const r of this.reqs) if (category === 'any' || r.category === category) this.cell(r.id, vp).visited = true;
  }

  interact(requirementId: string | undefined, vp: ViewportName) {
    if (requirementId && this.reqs.some((r) => r.id === requirementId)) this.cell(requirementId, vp).interacted = true;
  }

  block(requirementId: string, vp: ViewportName) {
    this.cell(requirementId, vp).blocked = true;
  }

  record(check: CheckResult, vp: ViewportName, path: string) {
    if (!this.reqs.some((r) => r.id === check.requirementId)) return;
    const c = this.cell(check.requirementId, vp);
    c.interacted = true;
    c.results.push({ status: check.status, strength: strengthOf(check.checkType, check), variation: this.technique.get(check.scenarioId ?? '') ?? 'unspecified', path, checkType: check.checkType });
  }

  statusOf(requirementId: string, vp: ViewportName): { status: ExecStatus; strength: ValidationStrength } {
    const req = this.reqs.find((r) => r.id === requirementId);
    const c = this.cells.get(`${requirementId}|${vp}`);
    if (!c) return { status: 'untested', strength: 'none' };
    // A responsive requirement says nothing at desktop width.
    if (req?.category === 'responsive' && vp === 'desktop') return { status: c.visited ? 'visited' : 'untested', strength: 'none' };
    const decisive = c.results.filter((r) => r.status === 'pass' || r.status === 'fail');
    const best = decisive.reduce<ValidationStrength>((s, r) => (RANK[r.strength] > RANK[s] ? r.strength : s), 'none');
    if (decisive.some((r) => r.status === 'fail' && RANK[r.strength] >= RANK.moderate)) return { status: 'failed', strength: best };
    const passes = decisive.filter((r) => r.status === 'pass');
    // Only passes that rest on real evidence count as a second variation, path or technique.
    const strongPasses = passes.filter((r) => RANK[r.strength] >= RANK.moderate);
    const variations = new Set(strongPasses.map((r) => r.variation));
    const paths = new Set(strongPasses.map((r) => r.path));
    if (strongPasses.some((r) => r.strength === 'strong') && (variations.size >= 2 || paths.size >= 2 || new Set(strongPasses.map((r) => r.checkType)).size >= 2)) return { status: 'fully-validated', strength: best };
    if (passes.length || decisive.length) return { status: 'partially-validated', strength: best };
    if (c.results.some((r) => r.status === 'inconclusive' || r.status === 'error')) return { status: c.blocked ? 'blocked' : 'inconclusive', strength: 'none' };
    if (c.blocked) return { status: 'blocked', strength: 'none' };
    if (c.interacted) return { status: 'interacted', strength: 'none' };
    return { status: c.visited ? 'visited' : 'untested', strength: 'none' };
  }

  rows(viewports: ViewportName[]): CoverageRow[] {
    return this.reqs.flatMap((r) =>
      viewports.map((vp) => {
        const c = this.cells.get(`${r.id}|${vp}`);
        const s = this.statusOf(r.id, vp);
        const res = c?.results ?? [];
        return {
          requirementId: r.id,
          category: r.category,
          risk: this.risk.get(r.id) ?? 'medium',
          viewport: vp,
          role: this.role,
          status: s.status,
          strength: s.strength,
          variations: [...new Set(res.map((x) => x.variation))],
          paths: [...new Set(res.map((x) => x.path))],
          checks: res.length,
          passes: res.filter((x) => x.status === 'pass').length,
          fails: res.filter((x) => x.status === 'fail').length,
        };
      }),
    );
  }

  /** Requirements to work on next: high risk and least established first. Fully validated ones last. */
  priorities(vp: ViewportName, n = 6): string[] {
    const order: Record<ExecStatus, number> = { untested: 0, visited: 1, interacted: 2, inconclusive: 3, 'partially-validated': 4, blocked: 6, failed: 7, 'fully-validated': 8 };
    const riskN = { high: 0, medium: 1, low: 2 };
    return this.reqs
      .map((r) => ({ id: r.id, s: this.statusOf(r.id, vp).status, risk: riskN[this.risk.get(r.id) ?? 'medium'] }))
      .sort((a, b) => order[a.s] - order[b.s] || a.risk - b.risk)
      .slice(0, n)
      .map((x) => `${x.id}(${x.s})`);
  }

  /** One compact line per requirement, for the model and for the report. */
  summary(viewports: ViewportName[]): string {
    return this.reqs
      .map((r) => `${r.id}: ${viewports.map((vp) => `${vp[0]}=${abbrev(this.statusOf(r.id, vp).status)}`).join(' ')}`)
      .join('\n');
  }

  totals(viewports: ViewportName[]): Record<ViewportName, Partial<Record<ExecStatus, number>>> {
    const out = {} as Record<ViewportName, Partial<Record<ExecStatus, number>>>;
    for (const vp of viewports) {
      const t: Partial<Record<ExecStatus, number>> = {};
      for (const r of this.reqs) {
        const s = this.statusOf(r.id, vp).status;
        t[s] = (t[s] ?? 0) + 1;
      }
      out[vp] = t;
    }
    return out;
  }
}

const abbrev = (s: ExecStatus) =>
  ({ untested: 'untested', visited: 'visited', interacted: 'touched', 'partially-validated': 'partial', 'fully-validated': 'VALIDATED', failed: 'FAILED', blocked: 'blocked', inconclusive: 'unclear' })[s];
