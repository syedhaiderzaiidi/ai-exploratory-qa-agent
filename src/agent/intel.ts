import type { AgentAction, CheckResult, Finding, ObservedElement, Observation, Requirement, RunConfig, RunReport, StepRecord, TestPlan } from '../shared/schemas.ts';
import { mergeA11y, placeholderOnlyLabels, runAxe, unannouncedErrors, type A11yIssue } from './audit/a11y.ts';
import { dialogFocus, judgeFocus, unreachableControls, walkFocus } from './audit/keyboard.ts';
import { compareViewports, evaluateLayout, type LayoutIssue, type RawLayout } from './audit/layout.ts';
import type { BrowserSession } from './executor.ts';
import { InvariantEngine, intentOf, pageKind, type Interaction, type Suspicion } from './oracles/invariants.ts';
import { assessSubmission } from './oracles/outcome.ts';
import { pathOf, stateFingerprint, type PageState } from './oracles/state.ts';
import { CoverageModel, strengthOf } from './strategy/coverage.ts';
import { featuresOf, selectHeuristics } from './strategy/heuristics.ts';
import { planViewports, sliceAt, viewportClass, type ViewportName, type ViewportSlice } from './strategy/viewports.ts';
import type { ValidationMemory } from './validator.ts';

/**
 * Version 2 run intelligence, kept beside the run loop rather than inside it:
 * deterministic audits for each new page state, invariants after every action,
 * the coverage model, viewport slices, progress guards and the conversion of all
 * of that into findings. None of it calls a model.
 */

export interface Guidance {
  strategy: RunConfig['strategy'];
  viewport: ViewportName;
  coverage?: string;
  priorities?: string[];
  charters?: string[];
  /** Problems found so far that the explorer need not re-establish. */
  known?: string[];
}

export interface RecordedSuspicion extends Suspicion {
  step: number;
  viewport: ViewportName;
  screenshot?: string;
  source: 'invariant' | 'ai-suspicion';
  reproduced?: boolean;
  trail?: string[];
}

interface AuditedIssue extends LayoutIssue {
  url: string;
  viewport: ViewportName;
  step: number;
  screenshot?: string;
  remeasured?: boolean;
}

const LOADING_LIMIT_MS = 8000;

export class RunIntel {
  readonly structured: boolean;
  readonly engine = new InvariantEngine({ loadingLimitMs: LOADING_LIMIT_MS });
  coverage!: CoverageModel;
  readonly viewportPlan: ViewportSlice[];
  readonly suspicions: RecordedSuspicion[] = [];
  readonly layoutIssues: AuditedIssue[] = [];
  a11y: A11yIssue[] = [];
  private readonly a11yByPath = new Map<string, A11yIssue[]>();
  private readonly layouts = new Map<string, Map<ViewportName, RawLayout>>();
  private readonly audited = new Set<string>();
  private readonly checkKeys = new Set<string>();
  private readonly tried = new Set<string>();
  readonly auditErrors: string[] = [];
  readonly notes: string[] = [];
  axeRuns = 0;
  states = 0;
  unchangedStreak = 0;
  unchangedStreakMax = 0;
  repeatRefusals = 0;
  /** Exploration was stopped because the page stopped changing. */
  stoppedNoProgress = false;
  private readonly config: RunConfig;
  private readonly requirements: Requirement[];

  constructor(config: RunConfig, requirements: Requirement[]) {
    this.config = config;
    this.requirements = requirements;
    this.structured = config.strategy === 'structured';
    const names = config.scope.checkResponsive ? config.viewports : config.viewports.filter((v) => v === 'desktop');
    this.viewportPlan = this.structured ? planViewports(config.maxSteps, names.length ? names : ['desktop']) : [];
  }

  onPlan(plan: TestPlan | undefined, role: string) {
    this.coverage = new CoverageModel(this.requirements, plan, role);
  }

  viewportNames(): ViewportName[] {
    return this.viewportPlan.length ? this.viewportPlan.map((s) => s.viewport.name) : ['desktop'];
  }

  /** The viewport slice a step belongs to (structured strategy only). */
  sliceFor(step: number) {
    return sliceAt(this.viewportPlan, step);
  }

  /** Run the free audits once per page and viewport, and feed the invariant engine. */
  async inspect(session: BrowserSession, obs: Observation, memory: ValidationMemory, step: number, firstLook: boolean): Promise<void> {
    const state = session.observedState;
    memory.currentState = state;
    if (!state) return;
    this.states += 1;
    const vp = viewportClass(obs.viewport.width);
    this.coverage.visit(categoryOf(pageKind(state)), vp);
    const detected: string[] = [];
    if (firstLook && this.structured) for (const s of this.engine.observe(state)) detected.push(this.keep(s, step, vp, 'invariant'));
    const key = `${pathOf(state.url)}|${vp}`;
    if (this.config.audits && this.structured && !this.audited.has(key)) {
      this.audited.add(key);
      const raw = await session.layout();
      if (raw) {
        const byVp = this.layouts.get(pathOf(state.url)) ?? new Map();
        byVp.set(vp, raw);
        this.layouts.set(pathOf(state.url), byVp);
        const issues = evaluateLayout(raw);
        for (const [other, layout] of byVp) if (other !== vp) issues.push(...(other === 'desktop' ? compareViewports(layout, raw) : vp === 'desktop' ? compareViewports(raw, layout) : []));
        memory.layoutIssues = issues;
        for (const i of issues) {
          this.layoutIssues.push({ ...i, url: state.url, viewport: vp, step });
          if (i.level === 'violation') detected.push(`${i.rule}: ${i.element} — ${i.detail}`);
        }
      }
      const found: A11yIssue[] = [];
      const axe = await runAxe(session.page, vp);
      this.axeRuns += 1;
      if (axe.error) this.auditErrors.push(axe.error);
      found.push(...axe.issues, ...placeholderOnlyLabels(state, vp));
      if (!axe.error) {
        // axe-core measures these with the full WCAG exceptions; keep one report, not two.
        const covered = new Set(['target-size', 'color-contrast', 'image-alt']);
        for (let k = this.layoutIssues.length - 1; k >= 0; k--) {
          const li = this.layoutIssues[k]!;
          if (li.url === state.url && li.viewport === vp && covered.has(li.rule)) this.layoutIssues.splice(k, 1);
        }
      }
      if (vp === 'desktop') {
        try {
          const stops = await walkFocus(session.page, 30);
          const focusable = state.fields.length + obs.elements.length;
          found.push(...judgeFocus(stops, focusable, state.url, vp), ...(await unreachableControls(session.page, state.url, vp)));
          // Leave focus where a user would find it.
          await session.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
        } catch (err) {
          this.auditErrors.push(`Keyboard walk failed: ${(err as Error).message.split('\n')[0]}`);
        }
      }
      if (state.dialogs.length) found.push(...(await dialogFocus(session.page, state.url, vp).catch(() => [])));
      this.a11yByPath.set(key, found);
      this.a11y.push(...found);
      for (const i of found.filter((x) => x.impact === 'critical' || x.impact === 'serious')) detected.push(`a11y ${i.rule} ×${i.count}`);
    }
    memory.a11yIssues = this.a11yByPath.get(key) ?? null;
    if (detected.length && this.structured) obs.detected = detected.slice(0, 8);
  }

  /** Re-run axe on demand (the accessibility_scan check). */
  async scanNow(session: BrowserSession, memory: ValidationMemory, vp: ViewportName) {
    const axe = await runAxe(session.page, vp);
    this.axeRuns += 1;
    const state = session.observedState;
    memory.a11yIssues = axe.error ? null : [...axe.issues, ...(state ? placeholderOnlyLabels(state, vp) : [])];
    if (memory.a11yIssues) this.a11y.push(...memory.a11yIssues);
  }

  /** Identical check on an unchanged page: the answer cannot differ, so it is refused. */
  isRepeatedCheck(action: AgentAction, state: PageState | null): boolean {
    if (action.type !== 'check' || !state) return false;
    const key = `${stateFingerprint(state)}|${action.checkType}|${action.requirementId}|${action.params.text ?? ''}|${action.params.query ?? ''}`;
    if (this.checkKeys.has(key)) {
      this.repeatRefusals += 1;
      return true;
    }
    this.checkKeys.add(key);
    return false;
  }

  guidance(vp: ViewportName, state: PageState | null): Guidance {
    if (!this.structured) return { strategy: 'direct', viewport: vp };
    const charters = state
      ? selectHeuristics(featuresOf(state), this.tried, 3).map((s) => {
          this.tried.add(`${s.heuristic.id}@${featuresOf(state).kind}`);
          return `[${s.heuristic.technique}] ${s.heuristic.charter}`;
        })
      : [];
    const known = this.suspicions.slice(-6).map((s) => s.title);
    return { strategy: 'structured', viewport: vp, coverage: this.coverage.summary(this.viewportNames()), priorities: this.coverage.priorities(vp), charters, known };
  }

  /** After a browser action: wait out spinners, run the invariants, track progress. */
  async afterAction(
    session: BrowserSession,
    action: AgentAction,
    target: ObservedElement | undefined,
    before: PageState | null,
    memory: ValidationMemory,
    step: number,
    vp: ViewportName,
  ): Promise<{ stop?: string; suspicions: RecordedSuspicion[] }> {
    if (!before) return { suspicions: [] };
    let after = await session.state();
    let waited = 0;
    if (after?.busy.length) {
      const w = await session.waitWhileBusy(LOADING_LIMIT_MS);
      after = w.state;
      waited = w.waitedMs;
    }
    if (!after) return { suspicions: [] };
    const interaction = interactionOf(action, target);
    memory.lastTargetItem = target?.item ?? null;
    memory.lastTargetName = target?.name ?? null;
    if (action.type === 'fill') memory.lastFill = { field: (target?.name ?? '').replace(/\s*\([^)]*\)\s*$/, ''), value: action.value };
    // The direct strategy is the minimal-orchestration baseline: no invariants, audits or guidance.
    const found = this.structured ? this.engine.afterAction(interaction, before, after, waited) : [];
    const kept: RecordedSuspicion[] = [];
    if (found.length) {
      const shot = await session.screenshot(`suspicion-${step}`);
      for (const s of found) {
        this.keep(s, step, vp, 'invariant', shot);
        kept.push(this.suspicions.at(-1)!);
      }
    }
    // Refusals that a screen reader would not announce.
    if (this.structured && intentOf(interaction) === 'submit') {
      const outcome = assessSubmission(before, after);
      this.a11y.push(...unannouncedErrors(after, outcome, vp));
    }
    const same = stateFingerprint(before) === stateFingerprint(after) && action.type !== 'set_viewport';
    this.unchangedStreak = same ? this.unchangedStreak + 1 : 0;
    this.unchangedStreakMax = Math.max(this.unchangedStreakMax, this.unchangedStreak);
    return { stop: this.progressStop(), suspicions: kept };
  }

  /** A step that could not change the page (a refused action). */
  noProgress(): string | undefined {
    this.unchangedStreak += 1;
    this.unchangedStreakMax = Math.max(this.unchangedStreakMax, this.unchangedStreak);
    return this.progressStop();
  }

  private progressStop(): string | undefined {
    if (this.unchangedStreak < this.config.maxUnchangedStates) return undefined;
    this.stoppedNoProgress = true;
    return `No visible change after ${this.unchangedStreak} consecutive actions; stopped exploring`;
  }

  recordCheck(result: CheckResult, vp: ViewportName) {
    result.strength = strengthOf(result.checkType, result);
    result.viewportName = vp;
    this.coverage.record(result, vp, pathOf(result.url));
  }

  recordInteraction(action: AgentAction, plan: TestPlan | undefined, vp: ViewportName) {
    const item = plan?.items.find((p) => p.id === action.scenarioId);
    for (const r of item?.requirementIds ?? []) this.coverage.interact(r, vp);
  }

  recordModelSuspicion(action: Extract<AgentAction, { type: 'suspect' }>, step: number, url: string, vp: ViewportName, screenshot?: string) {
    this.suspicions.push({
      signature: `ai|${pathOf(url)}|${action.title.toLowerCase().replace(/\d+/g, '#').slice(0, 60)}`,
      category: action.category === 'calculation' ? 'calculation' : action.category === 'usability' || action.category === 'content' ? 'usability' : 'state-change',
      title: action.title,
      expected: action.expected,
      actual: action.actual,
      strength: 'weak',
      basis: action.basis === 'requirement' ? 'explicit' : 'inferred',
      severity: action.basis === 'requirement' ? 'major' : 'minor',
      url,
      evidence: [action.rationale],
      step,
      viewport: vp,
      screenshot,
      source: 'ai-suspicion',
    });
    if (action.requirementId) this.coverage.interact(action.requirementId, vp);
  }

  private keep(s: Suspicion, step: number, vp: ViewportName, source: RecordedSuspicion['source'], screenshot?: string): string {
    this.suspicions.push({ ...s, step, viewport: vp, source, screenshot });
    return `${s.title} (expected ${s.expected}; actual ${s.actual})`;
  }

  runLevel(step: number) {
    if (!this.structured) return;
    for (const s of this.engine.runLevel()) this.keep(s, step, 'desktop', 'invariant');
  }
}

function categoryOf(kind: ReturnType<typeof pageKind>): Requirement['category'] | 'any' {
  switch (kind) {
    case 'cart':
      return 'cart';
    case 'checkout':
    case 'confirmation':
      return 'checkout';
    case 'login':
    case 'signup':
    case 'account':
      return 'auth';
    case 'search':
      return 'search';
    default:
      return 'ui';
  }
}

export function interactionOf(action: AgentAction, target?: ObservedElement): Interaction {
  const t = target ? { name: target.name, role: target.role, item: target.item, href: target.href, inputType: target.inputType } : undefined;
  switch (action.type) {
    case 'click':
      return { kind: 'click', target: t };
    case 'double_click':
      return { kind: 'double-click', target: t };
    case 'fill':
      return { kind: 'fill', target: t, value: action.value };
    case 'press':
      return { kind: 'press', key: action.key, target: t };
    case 'history':
      return { kind: action.direction === 'back' ? 'back' : action.direction === 'reload' ? 'reload' : 'navigate' };
    default:
      return { kind: 'navigate' };
  }
}

/* ------------------------------------------------------------------ */
/* Findings                                                            */
/* ------------------------------------------------------------------ */

export interface FindingContext {
  report: RunReport;
  nextId: () => string;
  preconditions: string[];
  stepsTo: (step: number) => string[];
  viewportAt: (step: number) => Finding['viewport'];
}

const IMPACT: Record<string, string> = {
  'state-change': 'Users get a different result from the one they asked for, which can put wrong quantities or items into an order.',
  'data-loss': 'Users lose what they typed and have to enter it again; some will give up.',
  'input-handling': 'Legitimate input is altered or refused, so real customers cannot complete the form correctly.',
  feedback: 'Users cannot tell whether their action worked and may repeat it.',
  loading: 'The task never visibly finishes; users wait or abandon it.',
  navigation: 'Users are sent somewhere other than where the control promised.',
  consistency: 'The page contradicts itself, which undermines trust in what it shows.',
  calculation: 'Customers may be charged or shown the wrong amount.',
  usability: 'Slower or more confusing for users; not a functional failure.',
};

const SEVERITY_PRIORITY: Record<Finding['severity'], Finding['priority']> = { critical: 'P1', major: 'P2', minor: 'P3', trivial: 'P4' };

export function suspicionFindings(intel: RunIntel, ctx: FindingContext): Finding[] {
  const out: Finding[] = [];
  const { report } = ctx;
  for (const s of intel.suspicions) {
    const step = report.steps.find((x) => x.index === s.step);
    let classification: Finding['classification'];
    if (s.category === 'usability' || s.strength === 'weak') classification = s.source === 'ai-suspicion' && s.category !== 'usability' ? 'suspected-defect' : 'usability-concern';
    else if (s.source === 'invariant' && s.strength === 'strong' && s.reproduced) classification = 'confirmed-defect';
    else classification = 'suspected-defect';
    const confidence: Finding['confidence'] = s.reproduced && s.strength === 'strong' ? 'high' : s.strength === 'weak' ? 'low' : 'medium';
    out.push({
      id: ctx.nextId(),
      title: s.title,
      description:
        s.source === 'ai-suspicion'
          ? `Reported by the ${report.provider.label} as ${s.basis === 'explicit' ? 'contradicting a requirement' : 'an inferred expectation'}; no deterministic oracle confirmed it.`
          : `Detected by the ${s.category} invariant after a user action. The expectation is ${s.basis === 'explicit' ? 'stated in a requirement' : 'inferred from common interface conventions, not from a written requirement'}.${s.evidence.length ? ` Evidence: ${s.evidence.join('; ')}.` : ''}`,
      classification,
      severity: s.severity,
      priority: SEVERITY_PRIORITY[s.severity],
      confidence,
      verificationStatus: s.reproduced === undefined ? 'not-attempted' : s.reproduced ? 'reproduced' : 'not-reproduced',
      applicationUrl: s.url || report.config.targetUrl,
      account: report.account,
      stepsVerified: !!s.trail,
      preconditions: ctx.preconditions,
      reproductionSteps: s.trail ?? (s.step >= 0 ? ctx.stepsTo(s.step) : []),
      expectedResult: s.expected,
      actualResult: s.actual,
      screenshot: s.screenshot ?? step?.screenshot,
      consoleErrors: [],
      networkErrors: [],
      browser: report.environment.browser,
      viewport: ctx.viewportAt(s.step),
      timestamp: step?.timestamp ?? new Date().toISOString(),
      businessImpact: IMPACT[s.category],
      discoverySource: s.source,
      validationMethod: s.source === 'invariant' ? `Before/after state comparison (${s.signature.split('|')[0]})${s.reproduced ? '; repeated in a fresh browser session' : ''}` : 'Model judgement with screenshot; not independently verified',
      basis: s.basis,
      evidenceQuality: s.strength,
      signature: s.signature,
      viewportName: s.viewport,
    });
  }
  return out;
}

export function auditFindings(intel: RunIntel, ctx: FindingContext): Finding[] {
  const out: Finding[] = [];
  const { report } = ctx;
  const base = (step: number) => ({
    account: report.account,
    preconditions: ctx.preconditions,
    consoleErrors: [],
    networkErrors: [],
    browser: report.environment.browser,
    viewport: ctx.viewportAt(step),
    timestamp: new Date().toISOString(),
  });
  // One finding per rule and element, across viewports and visits.
  const seen = new Map<string, Finding>();
  for (const i of intel.layoutIssues) {
    const key = `${i.rule}|${i.element}`;
    const had = seen.get(key);
    if (had) {
      had.occurrences = (had.occurrences ?? 1) + 1;
      if (had.viewportName && !had.viewportName.includes(i.viewport)) had.viewportName += `, ${i.viewport}`;
      continue;
    }
    const a11y = i.kind === 'accessibility';
    const f: Finding = {
      id: ctx.nextId(),
      title: `${a11y ? 'Accessibility' : i.kind === 'responsive' ? 'Layout' : 'Visual'}: ${i.detail}`,
      description: `Deterministic ${a11y ? 'accessibility' : 'layout'} audit rule "${i.rule}" on ${pathOf(i.url)} at the ${i.viewport} viewport.${i.wcag ? ` WCAG ${i.wcag}.` : ''}`,
      classification: a11y ? 'accessibility-violation' : i.level === 'concern' ? 'usability-concern' : i.remeasured ? 'confirmed-defect' : 'suspected-defect',
      severity: i.severity,
      priority: SEVERITY_PRIORITY[i.severity],
      confidence: i.level === 'violation' ? 'high' : 'medium',
      verificationStatus: i.remeasured === undefined ? 'not-attempted' : i.remeasured ? 'reproduced' : 'not-reproduced',
      applicationUrl: i.url,
      reproductionSteps: ctx.stepsTo(i.step),
      expectedResult: a11y ? 'Meets the stated accessibility criterion' : 'Content fits, is readable and every control is visible and usable',
      actualResult: `${i.element}: ${i.detail}`,
      ...base(i.step),
      businessImpact: a11y ? 'Some users cannot perceive or operate this part of the page.' : 'Users see broken, cut-off or unreachable content at this screen size.',
      discoverySource: 'audit',
      validationMethod: `Measured in the browser (${i.rule})${i.remeasured ? '; measured again in a fresh session' : ''}`,
      basis: 'inferred',
      evidenceQuality: i.level === 'violation' ? 'strong' : 'moderate',
      signature: `audit|${i.rule}|${i.element}`,
      viewportName: i.viewport,
      occurrences: 1,
    };
    seen.set(key, f);
    out.push(f);
  }
  for (const i of mergeA11y(intel.a11y)) {
    const sev: Finding['severity'] = i.impact === 'critical' ? 'critical' : i.impact === 'serious' ? 'major' : i.impact === 'moderate' ? 'minor' : 'trivial';
    out.push({
      id: ctx.nextId(),
      title: `Accessibility: ${i.help}`,
      description: `${i.source === 'axe' ? 'axe-core rule' : i.source === 'keyboard' ? 'Keyboard check' : 'Custom check'} "${i.rule}" (${i.count} element${i.count === 1 ? '' : 's'}).${i.wcag.length ? ` WCAG ${i.wcag.join(', ')}.` : ''} Automated checks cover only part of WCAG; this is not a conformance statement.`,
      classification: 'accessibility-violation',
      severity: sev,
      priority: SEVERITY_PRIORITY[sev],
      confidence: i.source === 'axe' ? 'high' : 'medium',
      verificationStatus: 'not-attempted',
      applicationUrl: i.url.split(' | ')[0]!,
      reproductionSteps: [`Open ${i.url.split(' | ')[0]} at the ${i.viewport} viewport`, i.source === 'keyboard' ? 'Press Tab repeatedly and watch the focused control' : 'Inspect the elements listed under "Actual result"'],
      expectedResult: i.help,
      actualResult: i.targets.join(' | '),
      ...base(0),
      businessImpact: 'Users of assistive technology or the keyboard cannot use this part of the page fully.',
      discoverySource: 'audit',
      validationMethod: i.source === 'axe' ? 'axe-core automated scan' : i.source === 'keyboard' ? 'Keyboard walk with focus-style comparison' : 'Page-state rule',
      basis: 'explicit',
      evidenceQuality: i.source === 'axe' ? 'strong' : 'moderate',
      signature: `a11y|${i.rule}`,
      viewportName: i.viewport,
      occurrences: i.count,
    });
  }
  return out;
}

/** Steps → one written line each, for evidence trails. */
export type StepLines = (steps: StepRecord[], upto: number) => string[];
