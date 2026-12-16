/**
 * Per-token prices used for budget reservation and cost estimates.
 *
 * Source: Anthropic first-party API price list (USD per million tokens) as
 * published in Anthropic's claude-api reference material cached on 2026-11-03,
 * recorded here on 2026-12-13. Verify against
 * https://platform.claude.com/docs/en/about-claude/pricing before any live run.
 * Unknown models have no price and are refused: the budget guard cannot work
 * without a price.
 */
export const PRICING_SOURCE = {
  description: 'Anthropic first-party API pricing (claude-api reference cache dated 2026-11-03)',
  url: 'https://platform.claude.com/docs/en/about-claude/pricing',
  recordedOn: '2026-12-13',
};

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  /** Prompts above this many input tokens are billed differently; we refuse them. */
  maxStandardInputTokens?: number;
  /**
   * Price of input read from the prompt cache. When not recorded, cache reads are
   * billed at the full input price here, so the estimate can only be too high.
   */
  cacheReadPerMTok?: number;
}

/** Writing a 5-minute prompt-cache entry costs 1.25 × the input price. */
export const CACHE_WRITE_MULTIPLIER = 1.25;

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'claude-opus-5-5': { inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 },
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
  'claude-haiku-5-5': { inputPerMTok: 0.1, outputPerMTok: 0.5, maxStandardInputTokens: 100_000 },
};

export const DEFAULT_LIVE_MODEL = 'claude-opus-5-5';

export function priceFor(model: string): ModelPrice | undefined {
  return MODEL_PRICES[model];
}

/**
 * Cost of one call. `inputTokens` are uncached input tokens; cache reads and
 * writes, when given, are priced separately.
 */
export function costUsd(price: ModelPrice, inputTokens: number, outputTokens: number, cache: { readTokens?: number; writeTokens?: number } = {}): number {
  const read = (cache.readTokens ?? 0) * (price.cacheReadPerMTok ?? price.inputPerMTok);
  const write = (cache.writeTokens ?? 0) * price.inputPerMTok * CACHE_WRITE_MULTIPLIER;
  return (inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok + read + write) / 1_000_000;
}
