import type { AssertionResult } from './assertions.ts';

export type Status = 'Pass' | 'Fail' | 'Blocked' | 'Inconclusive';

export interface VerdictInput {
  assertions: AssertionResult[];
  coverage: '' | 'full' | 'partial' | 'blocked';
  /** The case was cut short from outside: rate limit, budget, lost session. */
  interrupted?: string;
  /** Writes the guard stopped during this case. */
  blockedWrites: string[];
  refusedControls: string[];
}

/** The one place a test case gets its result. A Pass or a Fail always rests on a local check. */
export function decideVerdict(v: VerdictInput): { status: Status; why: string } {
  const failed = v.assertions.filter((a) => a.status === 'fail');
  const passed = v.assertions.filter((a) => a.status === 'pass');
  // Once the guard has interfered, a failed check may be our doing rather than the application's.
  const interference = v.refusedControls[0] ?? (v.blockedWrites[0] && `The safety guard stopped a request this case tried to send: ${v.blockedWrites[0]}`);
  if (interference && (failed.length || !passed.length || v.coverage !== 'full')) return { status: 'Blocked', why: interference };
  if (failed.length) return { status: 'Fail', why: `${failed.length} local check(s) failed.` };
  if (v.interrupted) return { status: 'Blocked', why: v.interrupted };
  if (v.coverage === 'blocked') return { status: 'Blocked', why: 'A precondition or step could not be carried out.' };
  if (v.assertions.some((a) => a.status === 'inconclusive')) return { status: 'Inconclusive', why: 'A check could not reach a verdict.' };
  if (passed.length && v.coverage === 'full') return { status: 'Pass', why: `${passed.length} local check(s) passed and were declared to cover the expected result.` };
  return { status: 'Inconclusive', why: passed.length ? 'The passing checks cover only part of the expected result.' : 'No local check verified the expected result.' };
}
