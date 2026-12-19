import { z } from 'zod';
import type { BenchmarkMetrics } from './benchmark.ts';
import type { TrustVerdict } from './gates.ts';

/**
 * A scored evaluation of one or more stored executions against a known defect
 * list. Saved beside the executions, never inside them: the originals stay as
 * they were written, and an evaluation can be recomputed or discarded.
 *
 * `origin` says how it came about. An `offline-replay` re-scores recorded
 * executions without running anything; it can show how the new metrics read an
 * old result, but it never counts as a new discovery.
 */
export const EvaluationSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,80}$/i),
  title: z.string().max(160),
  origin: z.enum(['benchmark-run', 'offline-replay']),
  createdAt: z.string(),
  /** Execution ids (runs or hybrid executions) this evaluation scored. */
  executionIds: z.array(z.string()).max(200),
  /** Plain description of the defect list used and who holds it; never its contents. */
  groundTruth: z.string().max(400),
  provider: z.object({ id: z.string(), model: z.string().optional(), live: z.boolean() }).optional(),
  costUsd: z.number().nullable(),
  durationMs: z.number().nullable(),
  /** The figures V2.1 reported for the same executions, kept so history stays comparable. */
  original: z.record(z.string(), z.unknown()).optional(),
  metrics: z.unknown(),
  verdict: z.unknown(),
  notes: z.array(z.string()).max(50).default([]),
});

export interface Evaluation {
  schemaVersion: 1;
  id: string;
  title: string;
  origin: 'benchmark-run' | 'offline-replay';
  createdAt: string;
  executionIds: string[];
  groundTruth: string;
  provider?: { id: string; model?: string; live: boolean };
  costUsd: number | null;
  durationMs: number | null;
  original?: Record<string, unknown>;
  metrics: BenchmarkMetrics;
  verdict: TrustVerdict;
  notes: string[];
}

export function parseEvaluation(raw: unknown): Evaluation | null {
  const parsed = EvaluationSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data.metrics as { kind?: string } | null;
  const v = parsed.data.verdict as { scope?: string } | null;
  if (m?.kind !== 'benchmark' || v?.scope !== 'agent-reliability') return null;
  return parsed.data as unknown as Evaluation;
}

export const ORIGIN_LABEL: Record<Evaluation['origin'], string> = {
  'benchmark-run': 'Benchmark run',
  'offline-replay': 'Offline replay of stored results (no new discoveries)',
};
