/**
 * A measured proportion that remembers what it was measured from.
 * With nothing to divide by, `value` is `null` ("unavailable"): never 0 and never 100%.
 */
export interface Ratio {
  value: number | null;
  numerator: number;
  denominator: number;
}

export function ratio(numerator: number, denominator: number): Ratio {
  return { value: denominator > 0 ? numerator / denominator : null, numerator, denominator };
}

export const percent = (r: Ratio | number | null, digits = 1): string => {
  const v = typeof r === 'number' || r === null ? r : r.value;
  return v === null ? 'Unavailable' : `${(v * 100).toFixed(digits)}%`;
};

export const round = (n: number, digits = 6): number => Math.round(n * 10 ** digits) / 10 ** digits;
