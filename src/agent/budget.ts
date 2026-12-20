import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BudgetExceededError } from './providers/types.ts';

/**
 * Application-level spend guard for live provider calls.
 *
 * - Every request reserves an upper-bound cost *before* it is sent.
 * - Reservations and settlements are persisted to disk synchronously under a
 *   lockfile, so spend survives restarts and concurrent processes see each other.
 * - A corrupt or unreadable ledger fails closed (never resets spend to $0).
 * - A reservation that never settles (crash, network failure) stays counted
 *   at its full reserved amount (conservative).
 * Limitations: it cannot see spend from other tools or other processes that
 * use a different ledger file with the same API key, and it relies on the
 * operator's statement of available funds because the API offers no balance
 * endpoint for normal keys.
 */

export interface LedgerEntry {
  id: string;
  runId: string;
  at: string;
  model: string;
  reservedUsd: number;
  actualUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  status: 'reserved' | 'settled' | 'unknown-charged';
}

interface LedgerFile {
  version: 1;
  entries: LedgerEntry[];
}

export interface LedgerLimits {
  /** Cumulative ceiling across all runs (development + benchmarking). */
  aggregateCapUsd: number;
  /** Funds the operator verified as available in the provider console. */
  verifiedFundsUsd: number;
}

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 5_000;

export class UsageLedger {
  readonly file: string;
  readonly limits: LedgerLimits;
  private data: LedgerFile;

  constructor(file: string, limits: LedgerLimits) {
    this.file = file;
    this.limits = limits;
    this.data = this.read();
  }

  private withLock<T>(fn: () => T): T {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const lock = `${this.file}.lock`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    let fd: number | undefined;
    while (fd === undefined) {
      try {
        fd = openSync(lock, 'wx');
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
          throw new BudgetExceededError(`Usage ledger lock failed: ${(err as Error).message}`);
        }
        try {
          if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
            unlinkSync(lock);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) {
          throw new BudgetExceededError('Usage ledger is locked by another process; refusing to risk overspend.');
        }
        // Short synchronous pause without spawning a shell.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      }
    }
    try {
      return fn();
    } finally {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
      try {
        unlinkSync(lock);
      } catch {
        /* ignore */
      }
    }
  }

  private read(): LedgerFile {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: 1, entries: [] };
      throw new BudgetExceededError(`Usage ledger could not be read (${(err as Error).message}); failing closed.`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new BudgetExceededError('Usage ledger contains invalid JSON; failing closed to protect spending caps.');
    }
    const ledger = parsed as Partial<LedgerFile>;
    if (ledger && ledger.version === 1 && Array.isArray(ledger.entries)) return ledger as LedgerFile;
    throw new BudgetExceededError('Usage ledger has an unrecognized format; failing closed to protect spending caps.');
  }

  private persist() {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmp, this.file);
  }

  /** Spend that counts against limits: settled actuals plus open/unknown reservations. */
  committedUsd(runId?: string): number {
    return this.data.entries
      .filter((e) => !runId || e.runId === runId)
      .reduce((s, e) => s + (e.status === 'settled' ? (e.actualUsd ?? 0) : e.reservedUsd), 0);
  }

  actualUsd(): number {
    return this.data.entries.reduce((s, e) => s + (e.status === 'settled' ? (e.actualUsd ?? 0) : 0), 0);
  }

  remainingAggregateUsd(): number {
    const committed = this.committedUsd();
    return Math.max(0, Math.min(this.limits.aggregateCapUsd - committed, this.limits.verifiedFundsUsd - committed));
  }

  /** Reserve before a request. Throws BudgetExceededError if any limit would be crossed. */
  reserve(runId: string, model: string, amountUsd: number, runBudgetUsd: number): LedgerEntry {
    if (!(amountUsd > 0) || !Number.isFinite(amountUsd)) throw new BudgetExceededError('Cost estimate unavailable; refusing the request.');
    return this.withLock(() => {
      // Re-read under lock so other ledger instances or processes are reflected.
      this.data = this.read();
      const runRemaining = runBudgetUsd - this.committedUsd(runId);
      const allowed = Math.min(runRemaining, this.remainingAggregateUsd());
      if (amountUsd > allowed + 1e-9) {
        throw new BudgetExceededError(
          `Next request needs up to $${amountUsd.toFixed(4)} but only $${Math.max(0, allowed).toFixed(4)} remains (run budget $${runBudgetUsd.toFixed(2)}, aggregate remaining $${this.remainingAggregateUsd().toFixed(2)}).`,
        );
      }
      const entry: LedgerEntry = {
        id: randomUUID(),
        runId,
        at: new Date().toISOString(),
        model,
        reservedUsd: amountUsd,
        actualUsd: null,
        inputTokens: 0,
        outputTokens: 0,
        status: 'reserved',
      };
      this.data.entries.push(entry);
      this.persist();
      return entry;
    });
  }

  settle(id: string, actualUsd: number, inputTokens: number, outputTokens: number) {
    this.withLock(() => {
      this.data = this.read();
      const e = this.data.entries.find((x) => x.id === id);
      if (!e) return;
      e.actualUsd = actualUsd;
      e.inputTokens = inputTokens;
      e.outputTokens = outputTokens;
      e.status = 'settled';
      this.persist();
    });
  }

  /** The request outcome is unknown (timeout, dropped connection): keep the full reservation. */
  markUnknown(id: string) {
    this.withLock(() => {
      this.data = this.read();
      const e = this.data.entries.find((x) => x.id === id);
      if (!e) return;
      e.status = 'unknown-charged';
      this.persist();
    });
  }

  entries(): readonly LedgerEntry[] {
    return this.data.entries;
  }
}

/**
 * Spending limits come only from the environment and default to zero, so live mode stays blocked until
 * LIVE_AGGREGATE_CAP_USD (lifetime ceiling) and LIVE_VERIFIED_FUNDS_USD are set on purpose. Earlier spend
 * recorded in the ledger always counts against the ceiling.
 */
const parseLimit = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export function ledgerFromEnv(dataDir: string, env: NodeJS.ProcessEnv = process.env): UsageLedger {
  const cap = parseLimit(env.LIVE_AGGREGATE_CAP_USD);
  const funds = parseLimit(env.LIVE_VERIFIED_FUNDS_USD);
  return new UsageLedger(path.join(dataDir, 'usage-ledger.json'), {
    aggregateCapUsd: cap,
    verifiedFundsUsd: funds,
  });
}
