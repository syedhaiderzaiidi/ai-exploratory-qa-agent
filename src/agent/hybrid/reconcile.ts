import type { Category, Comparison, CoverageRow, CoverageStatus, CoverageTotals, Criterion, Outcome, Side, TestResult, Weakness } from '../../shared/hybrid.ts';
import { GENERIC_REQUIREMENT } from './criteria.ts';

/**
 * Compares the two sources cell by cell, where a cell is one criterion under one
 * variant, input case and interaction path. Neither source is assumed to be
 * right, and nothing unresolved is ever reported as a pass. Pure functions.
 */

export interface ReconcileOptions {
  /** Evidence further apart than this is not treated as describing the same build. */
  maxEvidenceAgeDays: number;
  /** False when no AI explored: nothing can then have been missed by it. */
  aiRan?: boolean;
}

/** Same application, account and role, and (where both know it) the same version at a similar time. */
export function equivalent(a: TestResult, b: TestResult, opts: ReconcileOptions): string | null {
  if (a.origin !== b.origin) return 'different environment';
  if (a.account.alias !== b.account.alias) return 'different account';
  if (a.account.role !== b.account.role) return 'different role';
  if (a.appVersion !== 'unknown' && b.appVersion !== 'unknown' && a.appVersion !== b.appVersion) return 'different application version';
  const apart = Math.abs(Date.parse(a.at) - Date.parse(b.at));
  if (apart > opts.maxEvidenceAgeDays * 86_400_000) return 'evidence is outdated';
  return null;
}

export function cellKey(criterion: Criterion | undefined, r: TestResult): string {
  const path = criterion?.multiPath ? r.path : '';
  return [r.criterionId, r.variant ?? r.testCase ?? '', path].join('|');
}

export function sideOutcome(results: TestResult[]): Outcome | 'untested' {
  const any = (o: Outcome) => results.some((r) => r.outcome === o);
  return any('fail') ? 'fail' : any('pass') ? 'pass' : any('blocked') ? 'blocked' : any('inconclusive') ? 'inconclusive' : 'untested';
}

const unique = (xs: string[]) => [...new Set(xs)];
const overlaps = (a: string[], b: string[]) => a.length === 0 || b.length === 0 || a.some((x) => b.includes(x));

/** Volatile details removed, so one console message seen twice reads the same. */
export function normalise(message: string): string {
  return message.toLowerCase().replace(/https?:\/\/\S+/g, 'url').replace(/\d+/g, '#').slice(0, 160);
}

/** Do two failures describe one behaviour, not merely one requirement? */
export function sameFailure(a: TestResult, b: TestResult): boolean {
  if (!overlaps(a.failedItems, b.failedItems)) return false;
  const state = ['no-effect', 'wrong-state'];
  if (a.failure !== b.failure) return state.includes(a.failure ?? '') && state.includes(b.failure ?? '');
  return a.failure !== 'console-error' || normalise(a.actual) === normalise(b.actual);
}

export function reconcile(criteria: Criterion[], ai: TestResult[], deterministic: TestResult[], opts: ReconcileOptions): Comparison[] {
  const byId = new Map(criteria.map((c) => [c.id, c]));
  const cells = new Map<string, { ai: TestResult[]; det: TestResult[] }>();
  const put = (side: 'ai' | 'det', r: TestResult) => {
    const key = cellKey(byId.get(r.criterionId), r);
    const cell = cells.get(key) ?? { ai: [], det: [] };
    cell[side].push(r);
    cells.set(key, cell);
  };
  ai.forEach((r) => put('ai', r));
  deterministic.forEach((r) => put('det', r));

  const out: Comparison[] = [];
  for (const [key, cell] of cells) {
    const first = cell.det[0] ?? cell.ai[0]!;
    const criterion = byId.get(first.criterionId);
    const reasons: string[] = [];
    const comparable = cell.ai.filter((a) => {
      if (cell.det.length === 0) return true;
      const why = cell.det.map((d) => equivalent(a, d, opts));
      if (why.includes(null)) return true;
      reasons.push(`AI evidence is not comparable: ${why[0]}`);
      return false;
    });
    const aiOutcome = sideOutcome(comparable);
    const detOutcome = sideOutcome(cell.det);
    const side = (rs: TestResult[], outcome: Side['outcome']): Side => ({ outcome, resultIds: rs.map((r) => r.id), items: unique(rs.flatMap((r) => r.items)) });
    const aiSide = side(cell.ai, aiOutcome);
    const detSide = side(cell.det, detOutcome);
    let category: Category;
    let contradiction = false;
    let investigate = false;

    const unsure = (o: Outcome | 'untested') => o === 'blocked' || o === 'inconclusive';
    if (cell.ai.length && comparable.length === 0) {
      category = 'non-equivalent';
    } else if (unsure(aiOutcome) || unsure(detOutcome)) {
      category = 'unresolved';
      // Worth another look when one side reached a verdict the other could not.
      investigate = detOutcome === 'fail' || aiOutcome === 'fail' || (unsure(detOutcome) && aiOutcome === 'pass');
      reasons.push(...[...comparable, ...cell.det].filter((r) => unsure(r.outcome)).map((r) => `${r.source}: ${r.reason ?? r.actual}`));
    } else if (aiOutcome === 'untested') {
      category = detOutcome === 'fail' && opts.aiRan !== false ? 'missed-by-ai' : 'deterministic-only';
      investigate = category === 'missed-by-ai';
      const elsewhere = ai.some((r) => r.criterionId === first.criterionId && r.outcome === 'pass');
      if (investigate && elsewhere) reasons.push('The AI passed this criterion by another path, case or variant, but never exercised this one.');
    } else if (detOutcome === 'untested') {
      category = 'ai-only';
      reasons.push('No independent verification covers this.');
    } else {
      const aiItems = unique(comparable.flatMap((r) => r.items));
      const detItems = unique(cell.det.flatMap((r) => (r.outcome === 'fail' ? r.failedItems : r.items)));
      if (aiOutcome === 'pass' && detOutcome === 'pass') {
        const strong = comparable.some((r) => r.weaknesses.length === 0) && cell.det.some((r) => r.weaknesses.length === 0);
        const missing = criterion?.everyItem ? detItems.filter((i) => !aiItems.includes(i)) : [];
        category = strong && missing.length === 0 ? 'verified-pass' : 'partial-pass';
        if (!strong) reasons.push(`The passing assertion is weak: ${unique(comparable.flatMap((r) => r.weaknesses)).join(', ')}.`);
        if (missing.length) reasons.push(`The AI did not exercise ${missing.length} of ${detItems.length} items.`);
      } else if (aiOutcome === 'fail' && detOutcome === 'fail') {
        const same = comparable.filter((r) => r.outcome === 'fail').some((a) => cell.det.filter((d) => d.outcome === 'fail').some((d) => sameFailure(a, d)));
        category = same ? 'matching-failure' : 'different-failures';
        if (!same) reasons.push('Both failed, but not in the same way, so they are kept apart.');
      } else {
        category = aiOutcome === 'pass' ? 'potential-false-negative' : 'potential-false-positive';
        investigate = true;
        contradiction = overlaps(aiItems, detItems);
        if (!contradiction) reasons.push('The two sources exercised different items, so this may be a coverage mismatch.');
      }
    }
    out.push({
      key,
      criterionId: first.criterionId,
      requirementId: first.requirementId,
      feature: first.feature,
      variant: first.variant,
      testCase: first.testCase,
      path: criterion?.multiPath ? first.path : undefined,
      category,
      ai: aiSide,
      deterministic: detSide,
      contradiction,
      needsInvestigation: investigate,
      reasons: unique(reasons),
    });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/* ---------- Coverage ---------- */

interface Universe {
  items: string[];
  paths: string[];
}

/** What one source's results establish about one criterion. */
export function assess(criterion: Criterion, results: TestResult[], universe: Universe): { status: CoverageStatus; weaknesses: Weakness[]; untested: string[] } {
  if (results.length === 0) return { status: 'not-tested', weaknesses: [], untested: [] };
  const passes = results.filter((r) => r.outcome === 'pass');
  const strong = passes.filter((r) => r.weaknesses.length === 0);
  const weaknesses = new Set<Weakness>(passes.flatMap((r) => r.weaknesses));
  const untested: string[] = [];
  const need = (wanted: string[], got: string[], weakness: Weakness) => {
    const missing = wanted.filter((w) => !got.includes(w));
    if (missing.length) {
      weaknesses.add(weakness);
      untested.push(...missing);
    }
  };
  if (passes.length) {
    need(criterion.variants, strong.flatMap((r) => (r.variant ? [r.variant] : [])), 'missing-variants');
    need(criterion.cases, strong.flatMap((r) => (r.testCase ? [r.testCase] : [])), 'missing-cases');
    if (criterion.multiPath) need(universe.paths, strong.map((r) => r.path), 'single-path');
    if (criterion.everyItem) {
      const got = unique(strong.flatMap((r) => r.items));
      // With no list of items from anywhere, one item cannot stand for all of them.
      if (universe.items.length === 0 && got.length <= 1) weaknesses.add('single-item');
      else need(universe.items, got, 'single-item');
    }
  }
  const sorted = [...weaknesses].sort();
  const has = (o: Outcome) => results.some((r) => r.outcome === o);
  let status: CoverageStatus;
  if (has('fail')) status = 'failed';
  else if (passes.length) status = sorted.length ? 'partially-tested' : has('inconclusive') || has('blocked') ? 'partially-tested' : 'passed';
  else status = has('blocked') ? 'blocked' : 'inconclusive';
  return { status, weaknesses: sorted, untested };
}

const CONCLUSIVE: CoverageStatus[] = ['passed', 'failed', 'partially-tested'];

export function coverage(criteria: Criterion[], ai: TestResult[], deterministic: TestResult[], comparisons: Comparison[]): { rows: CoverageRow[]; totals: CoverageTotals } {
  const rows: CoverageRow[] = [];
  let attempted = 0;
  for (const c of criteria.filter((x) => x.requirementId !== GENERIC_REQUIREMENT)) {
    const mine = (rs: TestResult[]) => rs.filter((r) => r.criterionId === c.id);
    const a = mine(ai);
    const d = mine(deterministic);
    const universe: Universe = { items: unique([...a, ...d].flatMap((r) => r.items)), paths: unique([...a, ...d].map((r) => r.path)) };
    const aiView = assess(c, a, universe);
    const detView = assess(c, d, universe);
    const cells = comparisons.filter((x) => x.criterionId === c.id);
    const disputed = cells.some((x) => x.category === 'potential-false-negative' || x.category === 'potential-false-positive');
    let combined = assess(c, [...a, ...d], universe).status;
    // A disagreement is not a pass. A deterministic failure stays a failure.
    if (disputed && d.every((r) => r.outcome !== 'fail')) combined = 'inconclusive';
    if (a.length || d.length) attempted += 1;
    const agree = (aiView.status === 'passed' && detView.status === 'passed') || cells.some((x) => x.category === 'matching-failure');
    rows.push({
      criterionId: c.id,
      requirementId: c.requirementId,
      text: c.text,
      ai: aiView.status,
      deterministic: detView.status,
      combined,
      independentlyVerified: agree && !disputed,
      aiWeaknesses: aiView.weaknesses,
      untested: assess(c, [...a, ...d], universe).untested,
    });
  }
  const count = (pick: (r: CoverageRow) => boolean) => rows.filter(pick).length;
  return {
    rows,
    totals: {
      criteria: rows.length,
      attempted,
      ai: count((r) => CONCLUSIVE.includes(r.ai)),
      deterministic: count((r) => CONCLUSIVE.includes(r.deterministic)),
      independentlyVerified: count((r) => r.independentlyVerified),
      combined: count((r) => CONCLUSIVE.includes(r.combined)),
    },
  };
}
