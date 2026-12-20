import type { BenchmarkMetrics } from './benchmark.ts';
import { DEFAULT_QUALITY_CONFIG, GATE_IDS, type GateId, type QualityConfig } from './config.ts';
import { percent } from './ratio.ts';

/**
 * Trust gates: is the *agent* reliable on the evidence available?
 *
 * This is not release approval. A passing verdict says the agent found what it
 * should have, claimed nothing it could not support and left evidence a person
 * can check. It says nothing about whether the application is fit to ship; that
 * decision stays with people, who must read the defects themselves.
 */

export type GateResult = 'passed' | 'failed' | 'inconclusive' | 'not-applicable';

export const GATE_RESULT_LABEL: Record<GateResult, string> = { passed: 'Passed', failed: 'Failed', inconclusive: 'Inconclusive', 'not-applicable': 'Not applicable' };

export const TRUST_SCOPE_NOTICE =
  'This verdict describes how far the testing agent can be relied on, on the evidence listed. It does not say whether the application is ready to release; that decision belongs to people.';

export interface GateContext {
  /** `null` or absent when the application has no known defect list. */
  benchmark?: BenchmarkMetrics | null;
  /** The execution ran to its natural end. A cut-short run cannot pass a detection gate. */
  runComplete: boolean;
  /** Defects the system presents as confirmed (reproduced and verified, or accepted by a person). */
  accepted: Array<{ id: string; reproducible: boolean | null }>;
}

export interface Gate {
  id: GateId;
  label: string;
  critical: boolean;
  enabled: boolean;
  requirement: string;
  threshold: number;
  /** The measured value: a rate in 0..1, a count, or `null` when nothing was measured. */
  measured: number | null;
  result: GateResult;
  detail: string;
  /** Why a gate is not applicable: nothing to measure here, or no ground truth to measure against. */
  basis?: 'no-ground-truth' | 'nothing-to-measure' | 'disabled';
}

export interface TrustVerdict {
  scope: 'agent-reliability';
  result: GateResult;
  summary: string;
  gates: Gate[];
  failedCritical: GateId[];
  notice: string;
}

const EPS = 1e-9;

const LABEL: Record<GateId, { label: string; requirement: (t: number) => string }> = {
  'critical-detection': { label: 'Critical seeded-defect detection', requirement: (t) => `at least ${percent(t, 0)} of critical seeded defects detected` },
  'high-detection': { label: 'High-severity seeded-defect detection', requirement: (t) => `at least ${percent(t, 0)} of high-severity seeded defects detected` },
  'weighted-precision': { label: 'Weighted precision', requirement: (t) => `at least ${percent(t, 0)} of severity-weighted claims correct` },
  'critical-incorrect-passes': { label: 'Incorrect passes on known critical workflows', requirement: (t) => (t === 0 ? 'no incorrect pass on a known critical workflow' : `no more than ${t} incorrect pass${t === 1 ? '' : 'es'}`) },
  'evidence-reproducible': { label: 'Reproducible evidence on accepted defects', requirement: () => 'every accepted defect carries reproducible evidence' },
};

export function evaluateGates(ctx: GateContext, config: QualityConfig = DEFAULT_QUALITY_CONFIG): TrustVerdict {
  const b = ctx.benchmark ?? null;
  const gates: Gate[] = GATE_IDS.map((id) => {
    const s = config.gates[id];
    const gate: Gate = { id, label: LABEL[id].label, critical: s.critical, enabled: s.enabled, requirement: LABEL[id].requirement(s.threshold), threshold: s.threshold, measured: null, result: 'not-applicable', detail: '' };
    if (!s.enabled) return { ...gate, detail: 'Switched off in the quality configuration.', basis: 'disabled' };

    const na = (basis: NonNullable<Gate['basis']>, detail: string): Gate => ({ ...gate, result: 'not-applicable', basis, detail });
    const settle = (measured: number | null, ok: boolean, detail: string, needsCompleteRun: boolean): Gate => {
      if (ok && needsCompleteRun && !ctx.runComplete) return { ...gate, measured, result: 'inconclusive', detail: `${detail} The run did not finish, so a pass cannot be established.` };
      return { ...gate, measured, result: ok ? 'passed' : 'failed', detail };
    };

    if (id === 'critical-detection' || id === 'high-detection') {
      const sev = id === 'critical-detection' ? 'critical' : 'high';
      if (!b) return na('no-ground-truth', 'No known defect list for this application, so detection cannot be measured.');
      const d = b.detection.bySeverity[sev];
      if (d.total === 0) return na('nothing-to-measure', `The known defect list holds no ${sev}-severity defect.`);
      const rate = d.rate.value!;
      return settle(rate, rate + EPS >= s.threshold, `${d.full} of ${d.total} detected${d.partial ? `, ${d.partial} only partly` : ''}.`, true);
    }
    if (id === 'weighted-precision') {
      if (!b) return na('no-ground-truth', 'No known defect list for this application, so precision cannot be measured.');
      const p = b.precision.weighted;
      if (p.value === null) {
        if (b.precision.unweighted > 0) {
          return {
            ...gate,
            result: 'inconclusive',
            detail: `${b.precision.unweighted} judged claim${b.precision.unweighted === 1 ? '' : 's'} (${b.falsePositives} false positive${b.falsePositives === 1 ? '' : 's'}) lacked a recorded severity, so weighted precision could not be computed.`,
          };
        }
        return na('nothing-to-measure', 'The agent made no claim that could be judged against the known defects.');
      }
      return settle(p.value, p.value + EPS >= s.threshold, `Severity weight claimed correctly: ${p.earned} of ${p.possible}; ${b.falsePositives} false positive${b.falsePositives === 1 ? '' : 's'}.`, false);
    }
    if (id === 'critical-incorrect-passes') {
      if (!b) return na('no-ground-truth', 'No known critical workflow outcomes for this application.');
      const p = b.incorrectPass;
      if (p.criticalJudged === 0) return na('nothing-to-measure', 'The agent recorded no pass on a critical workflow whose true state is known.');
      return settle(p.criticalIncorrect, p.criticalIncorrect <= s.threshold, `${p.criticalIncorrect} of ${p.criticalJudged} passes on critical workflows were wrong.`, true);
    }
    // evidence-reproducible
    if (ctx.accepted.length === 0) return na('nothing-to-measure', 'No defect has been verified or accepted yet.');
    const missing = ctx.accepted.filter((a) => a.reproducible === false);
    if (missing.length) return { ...gate, measured: missing.length, result: 'failed', detail: `${missing.length} of ${ctx.accepted.length} lack reproducible evidence: ${missing.slice(0, 5).map((m) => m.id).join(', ')}${missing.length > 5 ? ', …' : ''}.` };
    const unknown = ctx.accepted.filter((a) => a.reproducible === null);
    if (unknown.length) return { ...gate, measured: unknown.length, result: 'inconclusive', detail: `${unknown.length} of ${ctx.accepted.length} could not be checked for reproducible evidence.` };
    return { ...gate, measured: 0, result: 'passed', detail: `All ${ctx.accepted.length} carry reproducible evidence.` };
  });

  const active = gates.filter((g) => g.enabled);
  const failed = active.filter((g) => g.result === 'failed');
  const failedCritical = failed.filter((g) => g.critical).map((g) => g.id);

  let result: GateResult;
  let summary: string;
  if (failed.length) {
    result = 'failed';
    summary = failedCritical.length
      ? `Failed: ${failedCritical.length} critical gate${failedCritical.length === 1 ? '' : 's'} failed (${failed.filter((g) => g.critical).map((g) => g.label).join('; ')}). No aggregate score can offset this.`
      : `Failed: ${failed.map((g) => g.label).join('; ')}.`;
  } else if (active.every((g) => g.result === 'not-applicable')) {
    result = 'not-applicable';
    summary = 'No gate could be applied to this execution.';
  } else if (active.some((g) => g.result === 'inconclusive') || active.some((g) => g.result === 'not-applicable' && g.basis === 'no-ground-truth')) {
    result = 'inconclusive';
    const open = active.filter((g) => g.result === 'inconclusive' || g.basis === 'no-ground-truth');
    summary = `Inconclusive: the evidence cannot establish ${open.map((g) => g.label.toLowerCase()).join('; ')}.`;
  } else {
    result = 'passed';
    summary = `Passed: ${active.filter((g) => g.result === 'passed').length} gate${active.filter((g) => g.result === 'passed').length === 1 ? '' : 's'} met on the evidence available.`;
  }
  return { scope: 'agent-reliability', result, summary, gates, failedCritical, notice: TRUST_SCOPE_NOTICE };
}
