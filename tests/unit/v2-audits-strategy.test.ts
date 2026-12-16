import { describe, expect, it } from 'vitest';
import { mergeA11y, placeholderOnlyLabels, unannouncedErrors, type A11yIssue } from '../../src/agent/audit/a11y.ts';
import { judgeFocus, type FocusStop } from '../../src/agent/audit/keyboard.ts';
import { compareViewports, contrastRatio, evaluateLayout, spacedEnough } from '../../src/agent/audit/layout.ts';
import { DisabledVision, MockVision, selectRegions, visionFromEnv } from '../../src/agent/audit/vision.ts';
import { failureSignature, mergeDuplicates } from '../../src/agent/dedupe.ts';
import { gateFor } from '../../src/agent/hybrid/investigate.ts';
import { assessSubmission } from '../../src/agent/oracles/outcome.ts';
import { CoverageModel, strengthOf } from '../../src/agent/strategy/coverage.ts';
import { featuresOf, probeValues, selectHeuristics } from '../../src/agent/strategy/heuristics.ts';
import { planViewports, sliceAt, viewportClass } from '../../src/agent/strategy/viewports.ts';
import { evaluateCheck, newMemory } from '../../src/agent/validator.ts';
import type { Comparison } from '../../src/shared/hybrid.ts';
import type { AgentAction, CheckResult, Finding } from '../../src/shared/schemas.ts';
import { observation } from '../support/fixtures.ts';
import { block, control, field, formPage, layout, state } from '../support/states.ts';

describe('layout audit (deterministic visual layer)', () => {
  it('reports sideways scrolling, broken pictures, overlap, clipping and low contrast', () => {
    const raw = layout({
      viewport: { width: 375, height: 812 },
      overflowPx: 120,
      overflowing: ['table.items'],
      images: [{ src: 'http://x/a.png', alt: '', decorative: true, complete: true, naturalWidth: 0, naturalHeight: 0, x: 0, y: 0, width: 50, height: 50, item: 'Cup' }],
      controls: [control('Pay', 10, 10, 100, 40), control('Cancel', 60, 20, 100, 40)],
      texts: [{ text: 'Fine print', color: 'rgb(170, 170, 170)', background: 'rgb(255, 255, 255)', fontSizePx: 14, bold: false }],
      clipped: [{ text: 'Long product description', hiddenPx: 40, hasExpander: false }],
    });
    const rules = evaluateLayout(raw).map((i) => i.rule);
    expect(rules).toEqual(expect.arrayContaining(['horizontal-overflow', 'broken-image', 'overlapping-controls', 'color-contrast', 'clipped-text']));
  });

  it('reports nothing on a clean layout', () => {
    const raw = layout({ controls: [control('Pay', 10, 10, 100, 40), control('Cancel', 200, 10, 100, 40)], texts: [{ text: 'Body', color: 'rgb(20, 20, 20)', background: 'rgb(255, 255, 255)', fontSizePx: 16, bold: false }] });
    expect(evaluateLayout(raw)).toEqual([]);
  });

  it('applies the WCAG 2.5.8 spacing exception to small but well-spaced targets', () => {
    const lonely = control('Help', 10, 10, 50, 20);
    expect(spacedEnough(lonely, [lonely, control('Next', 200, 10, 60, 40)])).toBe(true);
    const crowded = control('A', 10, 10, 16, 16);
    expect(spacedEnough(crowded, [crowded, control('B', 28, 10, 16, 16)])).toBe(false);
    expect(evaluateLayout(layout({ controls: [crowded, control('B', 28, 10, 16, 16)] })).map((i) => i.rule)).toContain('target-size');
  });

  it('computes contrast and compares viewports, allowing navigation behind a menu button', () => {
    expect(contrastRatio('rgb(0, 0, 0)', 'rgb(255, 255, 255)')).toBeCloseTo(21, 0);
    const wide = layout({ controls: [control('Checkout', 0, 0, 100, 40), control('About', 0, 0, 80, 30, { inNav: true })] });
    const narrow = layout({ viewport: { width: 375, height: 812 }, controls: [control('Checkout', 0, 0, 100, 40, { shown: false }), control('About', 0, 0, 80, 30, { inNav: true, shown: false })], menuToggle: true });
    expect(compareViewports(wide, narrow).map((i) => i.element)).toEqual(['Checkout']);
    // Same address, different contents (another search or basket): not a responsive fault.
    const list = (names: string[]) => names.map((n, k) => control(n, 0, k * 50, 100, 40));
    const wideList = layout({ controls: list(['Add A', 'Add B', 'Add C', 'Search']) });
    const narrowOther = layout({ viewport: { width: 375, height: 812 }, controls: list(['Add C', 'Search']) });
    expect(compareViewports(wideList, narrowOther)).toEqual([]);
  });
});

describe('accessibility helpers', () => {
  it('flags placeholder-only labels and refusals a screen reader would not announce', () => {
    const s = state({ fields: [field('email', '', { labelled: false, placeholder: 'Email' })] });
    expect(placeholderOnlyLabels(s, 'desktop')).toHaveLength(1);
    const after = formPage({ blocks: [block('Sorry, that email address is not valid.', 'text', { errorStyled: true })] });
    expect(unannouncedErrors(after, assessSubmission(formPage(), after), 'desktop').length).toBeGreaterThan(0);
    const announced = formPage({ blocks: [block('Sorry, that email address is not valid.', 'alert')] });
    expect(unannouncedErrors(announced, assessSubmission(formPage(), announced), 'desktop')).toEqual([]);
  });

  it('judges focus visibility and merges duplicate issues', () => {
    const stop = (id: number, name: string, visible: boolean): FocusStop => ({ id, name, focusedStyle: visible ? 'outline:2px' : 'none', restingStyle: 'none' });
    const issues = judgeFocus([stop(1, 'Home', true), stop(2, 'Cart', false)], 2, 'http://x/', 'desktop');
    expect(issues.find((i) => i.rule === 'focus-not-visible')?.targets).toEqual(['Cart']);
    expect(issues.map((i) => i.rule)).toContain('focus-not-visible');
    const a: A11yIssue = { rule: 'image-alt', source: 'axe', impact: 'serious', help: 'Images need alt text', wcag: ['1.1.1'], targets: ['img.a'], count: 1, url: 'http://x/', viewport: 'desktop' };
    expect(mergeA11y([a, { ...a, targets: ['img.b'] }])).toHaveLength(1);
  });
});

describe('optional AI vision layer', () => {
  it('is disabled unless explicitly built in, and only gets targeted regions', async () => {
    expect(visionFromEnv({ VISION_ENABLED: '1' }).analyzer).toBeInstanceOf(DisabledVision);
    const raw = layout({ images: [{ src: 'http://x/a.png', alt: 'a', decorative: false, complete: true, naturalWidth: 0, naturalHeight: 0, x: 5, y: 6, width: 50, height: 50, item: 'Cup' }] });
    const regions = selectRegions(raw, evaluateLayout(raw));
    expect(regions.length).toBeGreaterThan(0);
    expect(regions.length).toBeLessThanOrEqual(4);
    const mock = new MockVision([] as never);
    expect(mock).toBeDefined();
  });
});

describe('coverage model', () => {
  const reqs = [
    { id: 'REQ-A', text: 'Totals are correct', category: 'cart' as const },
    { id: 'REQ-R', text: 'Works on phones', category: 'responsive' as const },
  ];
  const check = (requirementId: string, checkType: CheckResult['checkType'], status: CheckResult['status'], actual = '', scenarioId?: string): CheckResult =>
    ({ stepIndex: 0, requirementId, checkType, status, expected: '', actual, url: 'http://x/cart', scenarioId }) as CheckResult;

  it('rates evidence strength by what the check can prove', () => {
    expect(strengthOf('total_equals_sum')).toBe('strong');
    expect(strengthOf('text_visible')).toBe('weak');
    // A captured console error is direct evidence; an empty log is not.
    expect(strengthOf('no_console_errors', { status: 'fail', actual: 'Uncaught TypeError' })).toBe('moderate');
    expect(strengthOf('no_console_errors', { status: 'pass', actual: 'No errors' })).toBe('weak');
    expect(strengthOf('submission_rejected', { status: 'pass', actual: 'Refused: New message' })).toBe('strong');
    expect(strengthOf('submission_rejected', { status: 'pass', actual: 'Visible message: "x"' })).toBe('weak');
  });

  it('needs more than one superficial assertion to call a requirement fully validated', () => {
    const plan = { items: [{ id: 'S1', title: 'a', requirementIds: ['REQ-A'], technique: 'positive' as const, risk: 'high' as const, rationale: '' }, { id: 'S2', title: 'b', requirementIds: ['REQ-A'], technique: 'boundary' as const, risk: 'high' as const, rationale: '' }] };
    const m = new CoverageModel(reqs, plan);
    m.record(check('REQ-A', 'text_visible', 'pass'), 'desktop', '/cart');
    expect(m.statusOf('REQ-A', 'desktop').status).toBe('partially-validated');
    m.record(check('REQ-A', 'total_equals_sum', 'pass', '', 'S1'), 'desktop', '/cart');
    expect(m.statusOf('REQ-A', 'desktop').status).toBe('partially-validated');
    m.record(check('REQ-A', 'total_equals_sum', 'pass', '', 'S2'), 'desktop', '/cart');
    expect(m.statusOf('REQ-A', 'desktop').status).toBe('fully-validated');
    // A weak failing assertion does not mark the requirement failed.
    m.record(check('REQ-A', 'text_visible', 'fail'), 'desktop', '/cart');
    expect(m.statusOf('REQ-A', 'desktop').status).toBe('fully-validated');
  });

  it('never counts responsive coverage from desktop', () => {
    const m = new CoverageModel(reqs, undefined);
    m.record(check('REQ-R', 'no_horizontal_overflow', 'pass'), 'desktop', '/');
    expect(m.statusOf('REQ-R', 'desktop').status).not.toMatch(/validated/);
    expect(m.statusOf('REQ-R', 'mobile').status).toBe('untested');
  });
});

describe('heuristics and viewports', () => {
  it('adapts techniques to the page and does not repeat one on the same kind of page', () => {
    const f = featuresOf(formPage({ fields: [field('email', '', { type: 'email', required: true, maxLength: 40 })] }));
    const first = selectHeuristics(f, new Set(), 3);
    expect(first.length).toBeGreaterThan(0);
    const tried = new Set(first.map((s) => `${s.heuristic.id}@${f.kind}`));
    expect(selectHeuristics(f, tried, 3).map((s) => s.heuristic.id)).not.toEqual(expect.arrayContaining(first.map((s) => s.heuristic.id)));
    const probes = probeValues(field('name', '', { maxLength: 10 }));
    expect(probes.some((p) => p.value.length === 10)).toBe(true);
    expect(probes.some((p) => p.value.length === 11)).toBe(true);
  });

  it('reserves steps for narrow viewports', () => {
    const plan = planViewports(80);
    expect(plan.map((s) => s.viewport.name)).toEqual(['desktop', 'mobile']);
    expect(sliceAt(plan, 79)?.viewport.name).toBe('mobile');
    expect(planViewports(5)).toHaveLength(1);
    expect(viewportClass(375)).toBe('mobile');
    expect(viewportClass(800)).toBe('tablet');
  });
});

describe('structured de-duplication', () => {
  const finding = (id: string, extra: Partial<Finding> = {}): Finding =>
    ({ id, title: 'x', description: '', classification: 'suspected-defect', severity: 'minor', priority: 'P3', confidence: 'medium', verificationStatus: 'not-attempted', applicationUrl: 'http://x/cart', preconditions: [], reproductionSteps: [], expectedResult: 'Total 10', actualResult: 'Total 12', consoleErrors: [], networkErrors: [], browser: 'chromium', viewport: { width: 1, height: 1 }, timestamp: '', ...extra }) as Finding;

  it('merges repeats of one behaviour and keeps the strongest classification', () => {
    const a = finding('A', { signature: 'add-count|/cart|Add #|Basket', viewportName: 'desktop' });
    const b = finding('B', { signature: 'add-count|/cart|Add #|Basket', classification: 'confirmed-defect', viewportName: 'mobile' });
    const merged = mergeDuplicates([a, b]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ classification: 'confirmed-defect', occurrences: 2, relatedFindings: ['A'] });
    expect(merged[0]!.viewportName).toContain('desktop');
  });

  it('keeps distinct defects on the same page apart', () => {
    const a = finding('A', { checkType: 'total_equals_sum', requirementId: 'REQ-1' });
    const b = finding('B', { checkType: 'line_subtotals_consistent', requirementId: 'REQ-1' });
    const c = finding('C', { signature: 'value-lost|/cart|Show|notes' });
    expect(new Set([a, b, c].map(failureSignature)).size).toBe(3);
    expect(mergeDuplicates([a, b, c])).toHaveLength(3);
  });
});

describe('reinvestigation expected-value gate', () => {
  const cmp = (ai: string, det: string): Comparison => ({ key: 'k', criterionId: 'c', requirementId: 'REQ-1', category: 'potential-false-negative', ai: { outcome: ai, resultIds: [] }, deterministic: { outcome: det, resultIds: [] }, contradiction: false, needsInvestigation: true, reasons: [] }) as unknown as Comparison;

  it('does not pay to re-confirm a reproduced deterministic failure', () => {
    expect(gateFor(cmp('pass', 'fail'), 'fail')).toMatchObject({ decision: 'skip', resolution: 'confirmed' });
  });

  it('skips coverage gaps and asks the AI only where it can add information', () => {
    expect(gateFor(cmp('untested', 'pass'), 'pass').decision).toBe('skip');
    expect(gateFor(cmp('fail', 'pass'), 'pass').decision).toBe('ask-ai');
    expect(gateFor(cmp('fail', 'inconclusive'), undefined).decision).toBe('ask-ai');
    expect(gateFor(cmp('untested', 'fail'), undefined).decision).toBe('ask-ai');
  });
});

describe('version-2 checks in the validator', () => {
  const check = (checkType: string, text?: string): Extract<AgentAction, { type: 'check' }> => ({ type: 'check', checkType, requirementId: 'REQ-1', params: { text }, rationale: 'r' }) as never;

  it('quantity_changed_by compares the item before and after the control', () => {
    const m = newMemory();
    m.beforeState = state({ quantities: [{ item: 'Cup', value: 2 }] });
    m.currentState = state({ quantities: [{ item: 'Cup', value: 1 }] });
    m.lastTargetItem = 'Cup';
    expect(evaluateCheck(check('quantity_changed_by', '+1'), observation(), m, 1).status).toBe('fail');
    m.currentState = state({ quantities: [{ item: 'Cup', value: 3 }] });
    expect(evaluateCheck(check('quantity_changed_by', '+1'), observation(), m, 1).status).toBe('pass');
  });

  it('field_retains_value reads the field, not the page text', () => {
    const m = newMemory();
    m.lastFill = { field: 'Postcode', value: 'SW1A 1AA' };
    m.currentState = state({ fields: [field('pc', 'SW1A', { name: 'Postcode' })] });
    expect(evaluateCheck(check('field_retains_value'), observation(), m, 1).status).toBe('fail');
    m.currentState = state({ fields: [field('pc', 'SW1A 1AA', { name: 'Postcode' })] });
    expect(evaluateCheck(check('field_retains_value'), observation(), m, 1).status).toBe('pass');
  });

  it('submission checks use the before/after pair and say INCONCLUSIVE when they cannot judge', () => {
    const m = newMemory();
    m.beforeState = formPage();
    m.currentState = formPage();
    expect(evaluateCheck(check('submission_accepted'), observation(), m, 1).status).toBe('inconclusive');
    m.currentState = formPage({ blocks: [block('That email is not valid', 'text', { errorStyled: true })] });
    expect(evaluateCheck(check('submission_accepted'), observation(), m, 1).status).toBe('fail');
    expect(evaluateCheck(check('submission_rejected'), observation(), m, 1).status).toBe('pass');
  });
});
