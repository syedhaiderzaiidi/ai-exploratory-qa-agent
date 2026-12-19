import { z } from 'zod';
import { DEFAULT_WEIGHTS, SeverityWeightsSchema, type SeverityWeights } from './severity.ts';

/**
 * Operator-tunable settings for evaluation and trust gates. Read from a JSON
 * file (`<DATA_DIR>/quality.config.json` or `QUALITY_CONFIG`), never from the
 * dashboard, so a tester cannot loosen the gates from the page that reports them.
 */

export const GATE_IDS = ['critical-detection', 'high-detection', 'weighted-precision', 'critical-incorrect-passes', 'evidence-reproducible'] as const;
export type GateId = (typeof GATE_IDS)[number];

const rate = z.number().finite().min(0).max(1);

const GateSettingSchema = z.object({
  enabled: z.boolean().default(true),
  /** A failed critical gate can never be outweighed by the others. */
  critical: z.boolean(),
  /** Minimum rate for detection and precision gates; maximum count for incorrect passes; unused for evidence. */
  threshold: z.number().finite().min(0),
});
export type GateSetting = z.infer<typeof GateSettingSchema>;

export const DEFAULT_GATES: Record<GateId, GateSetting> = {
  'critical-detection': { enabled: true, critical: true, threshold: 1 },
  'high-detection': { enabled: true, critical: false, threshold: 0.9 },
  'weighted-precision': { enabled: true, critical: false, threshold: 0.95 },
  'critical-incorrect-passes': { enabled: true, critical: true, threshold: 0 },
  'evidence-reproducible': { enabled: true, critical: true, threshold: 0 },
};

export const QualityConfigSchema = z.object({
  weights: SeverityWeightsSchema.default({ ...DEFAULT_WEIGHTS }),
  /** Share of a defect's weight a partial detection earns in the risk-weighted figure (never in a gate). */
  partialCredit: rate.default(0.5),
  /** Requirement categories whose workflows are treated as critical when no explicit list is given. */
  criticalCategories: z.array(z.string().min(1).max(40)).max(20).default(['auth', 'cart', 'checkout']),
  /** Requirement ids always treated as critical, whatever their category. */
  criticalRequirementIds: z.array(z.string().min(1).max(60)).max(200).default([]),
  gates: z.partialRecord(z.enum(GATE_IDS), GateSettingSchema.partial()).default({}),
});
export type QualityConfigInput = z.input<typeof QualityConfigSchema>;

export interface QualityConfig {
  weights: SeverityWeights;
  partialCredit: number;
  criticalCategories: string[];
  criticalRequirementIds: string[];
  gates: Record<GateId, GateSetting>;
}

export type ConfigResult = { ok: true; config: QualityConfig } | { ok: false; errors: string[] };

/** Defaults for everything left out; rejects values that would make a gate meaningless. */
export function parseQualityConfig(input: unknown = {}): ConfigResult {
  // Weights may be given for some severities only; the rest keep their defaults.
  const given = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const weights = given.weights && typeof given.weights === 'object' ? { ...DEFAULT_WEIGHTS, ...(given.weights as object) } : given.weights;
  const parsed = QualityConfigSchema.safeParse({ ...given, ...(given.weights === undefined ? {} : { weights }) });
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`) };
  const gates = Object.fromEntries(GATE_IDS.map((id) => [id, { ...DEFAULT_GATES[id], ...parsed.data.gates[id] }])) as Record<GateId, GateSetting>;
  const errors: string[] = [];
  for (const id of ['critical-detection', 'high-detection', 'weighted-precision'] as const) if (gates[id].threshold > 1) errors.push(`gates.${id}.threshold: a rate must be between 0 and 1`);
  if (gates['critical-incorrect-passes'].threshold % 1 !== 0) errors.push('gates.critical-incorrect-passes.threshold: must be a whole number');
  if (errors.length) return { ok: false, errors };
  return { ok: true, config: { ...parsed.data, gates } };
}

export const DEFAULT_QUALITY_CONFIG: QualityConfig = (parseQualityConfig({}) as { ok: true; config: QualityConfig }).config;

/** A requirement is critical when configured by id, or when its category is a critical one. */
export function isCriticalRequirement(req: { id: string; category?: string }, config: Pick<QualityConfig, 'criticalCategories' | 'criticalRequirementIds'>): boolean {
  return config.criticalRequirementIds.includes(req.id) || (!!req.category && config.criticalCategories.includes(req.category));
}
