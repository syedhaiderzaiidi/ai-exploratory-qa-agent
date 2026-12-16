import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { UsageLedger, ledgerFromEnv } from '../../src/agent/budget.ts';
import { BudgetExceededError } from '../../src/agent/providers/types.ts';
import { costUsd, priceFor } from '../../src/agent/pricing.ts';
import { tempDir } from '../support/fixtures.ts';

const limits = { aggregateCapUsd: 1, verifiedFundsUsd: 5 };

describe('usage ledger', () => {
  it('reserves before a request and settles to the actual cost', () => {
    const l = new UsageLedger(path.join(tempDir(), 'ledger.json'), limits);
    const e = l.reserve('run1', 'm', 0.2, 0.5);
    expect(l.committedUsd()).toBeCloseTo(0.2);
    l.settle(e.id, 0.05, 1000, 200);
    expect(l.committedUsd()).toBeCloseTo(0.05);
    expect(l.actualUsd()).toBeCloseTo(0.05);
  });

  it('enforces the lower of run budget and aggregate allowance', () => {
    const l = new UsageLedger(path.join(tempDir(), 'ledger.json'), limits);
    expect(() => l.reserve('run1', 'm', 0.3, 0.25)).toThrow(BudgetExceededError);
    l.reserve('run2', 'm', 0.9, 5);
    expect(() => l.reserve('run3', 'm', 0.2, 5)).toThrow(/remains/);
  });

  it('refuses when funds are not verified or the estimate is unknown', () => {
    const l = new UsageLedger(path.join(tempDir(), 'ledger.json'), { aggregateCapUsd: 15, verifiedFundsUsd: 0 });
    expect(() => l.reserve('r', 'm', 0.01, 1)).toThrow(BudgetExceededError);
    const l2 = new UsageLedger(path.join(tempDir(), 'ledger.json'), limits);
    expect(() => l2.reserve('r', 'm', Number.NaN, 1)).toThrow(/estimate unavailable/);
  });

  it('keeps unknown-outcome reservations fully counted and persists across restarts', () => {
    const file = path.join(tempDir(), 'ledger.json');
    const l = new UsageLedger(file, limits);
    const e = l.reserve('r', 'm', 0.4, 1);
    l.markUnknown(e.id);
    const reopened = new UsageLedger(file, limits);
    expect(reopened.committedUsd()).toBeCloseTo(0.4);
    expect(reopened.remainingAggregateUsd()).toBeCloseTo(0.6);
  });

  it('sees reservations made by another ledger instance (concurrent runs)', () => {
    const file = path.join(tempDir(), 'ledger.json');
    const a = new UsageLedger(file, limits);
    const b = new UsageLedger(file, limits);
    a.reserve('r1', 'm', 0.7, 1);
    expect(() => b.reserve('r2', 'm', 0.4, 1)).toThrow(BudgetExceededError);
  });

  it('has no spending allowance unless limits are configured explicitly', () => {
    const none = ledgerFromEnv(tempDir(), {});
    expect(none.limits.aggregateCapUsd).toBe(0);
    expect(none.limits.verifiedFundsUsd).toBe(0);
    expect(none.remainingAggregateUsd()).toBe(0);
    expect(ledgerFromEnv(tempDir(), { LIVE_AGGREGATE_CAP_USD: '', LIVE_VERIFIED_FUNDS_USD: 'abc' }).remainingAggregateUsd()).toBe(0);
    expect(ledgerFromEnv(tempDir(), { LIVE_AGGREGATE_CAP_USD: '-5', LIVE_VERIFIED_FUNDS_USD: '10' }).remainingAggregateUsd()).toBe(0);
  });

  it('uses exactly the configured ceiling and funds', () => {
    const l = ledgerFromEnv(tempDir(), { LIVE_AGGREGATE_CAP_USD: '500', LIVE_VERIFIED_FUNDS_USD: '100' });
    expect(l.limits.aggregateCapUsd).toBe(500);
    expect(l.remainingAggregateUsd()).toBe(100);
  });
});

describe('pricing', () => {
  it('knows recorded models and refuses unknown ones', () => {
    expect(costUsd(priceFor('claude-opus-5-5')!, 1_000_000, 100_000)).toBeCloseTo(6);
    expect(priceFor('some-unknown-model')).toBeUndefined();
  });
});
