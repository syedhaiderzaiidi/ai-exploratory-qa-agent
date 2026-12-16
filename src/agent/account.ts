import type { ApplicationAdapter } from './adapters/index.ts';
import type { Account, RunConfig } from '../shared/schemas.ts';

/**
 * Which test account a run used, in a form that is safe to print in a report.
 * Only an alias and a role are kept: never a password, and never a username
 * unless the application itself publishes it as a test account. The alias is
 * not sent to the model provider.
 */
export function resolveAccount(config: RunConfig, adapter?: ApplicationAdapter): Account {
  const creds = config.credentials;
  if (!creds) return { alias: 'none (signed out)', role: 'Anonymous visitor' };
  // A published account is identified by its own name, whatever alias was typed in.
  const published = adapter?.publishedAccounts?.[creds.username];
  if (published) return { alias: creds.username, role: published };

  const safe = (value: string | undefined, namesUser: (v: string) => boolean) => {
    const v = value?.trim();
    if (!v) return undefined;
    const leaks = v.toLowerCase().includes(creds.password.toLowerCase()) || v.includes('@') || namesUser(v);
    return leaks ? undefined : v;
  };
  // An alias may not contain the username in any casing. A role is a category, so a
  // user called "shopper" can still have the role "Shopper".
  const inAlias = (v: string) => v.toLowerCase().includes(creds.username.toLowerCase());
  const inRole = (v: string) => v.includes(creds.username);
  return {
    alias: safe(config.account?.alias, inAlias) ?? 'test account (no alias given)',
    role: safe(config.account?.role, inRole) ?? 'not specified',
  };
}
