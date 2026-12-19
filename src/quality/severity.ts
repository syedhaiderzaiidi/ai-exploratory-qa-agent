import { z } from 'zod';

/**
 * Risk severity and its weights.
 *
 * Stored reports use `critical | major | minor | trivial`. Weighting uses the
 * names QA teams usually quote, `critical | high | medium | low`. The mapping is
 * fixed and applied on read, so no stored report is rewritten:
 * major → high, minor → medium, trivial → low.
 */
export const RISK_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];

const MAP: Record<string, RiskSeverity> = {
  critical: 'critical',
  major: 'high',
  high: 'high',
  minor: 'medium',
  medium: 'medium',
  trivial: 'low',
  low: 'low',
};

/** `undefined` for a value that is not a known severity: the caller must say "not recorded", not guess. */
export function toRiskSeverity(value: string | undefined | null): RiskSeverity | undefined {
  return value ? MAP[value.toLowerCase()] : undefined;
}

export const SEVERITY_LABEL: Record<RiskSeverity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

export interface SeverityWeights {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export const DEFAULT_WEIGHTS: Readonly<SeverityWeights> = Object.freeze({ critical: 10, high: 5, medium: 2, low: 1 });

const weight = z.number().finite().min(0).max(1000);

/** Weights must not rise as severity falls, and at least one must count. */
export const SeverityWeightsSchema = z
  .object({ critical: weight, high: weight, medium: weight, low: weight })
  .refine((w) => w.critical >= w.high && w.high >= w.medium && w.medium >= w.low, { message: 'weights must not increase as severity decreases (critical ≥ high ≥ medium ≥ low)' })
  .refine((w) => w.critical + w.high + w.medium + w.low > 0, { message: 'at least one weight must be greater than zero' });

export type WeightsResult = { ok: true; weights: SeverityWeights } | { ok: false; errors: string[] };

/** Fills in defaults for omitted severities; rejects anything that is not a sane weight. */
export function parseWeights(input: unknown): WeightsResult {
  const partial = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const parsed = SeverityWeightsSchema.safeParse({ ...DEFAULT_WEIGHTS, ...partial });
  if (parsed.success) return { ok: true, weights: parsed.data };
  return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'weights'}: ${i.message}`) };
}

export function weightOf(severity: RiskSeverity, weights: SeverityWeights = DEFAULT_WEIGHTS): number {
  return weights[severity];
}

export const emptyBySeverity = <T>(make: () => T): Record<RiskSeverity, T> => ({ critical: make(), high: make(), medium: make(), low: make() });
