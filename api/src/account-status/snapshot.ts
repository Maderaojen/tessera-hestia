import { readFile } from 'node:fs/promises';
import { ACCOUNT_STATUS_PATH } from '../config.js';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import type { AccountStatus } from '../account-readers/types.js';
import { accountWindows, stampWindows } from './windows.js';

// The one place quota readings live. Every sweep (schedule, sidebar view,
// manual refresh) writes it; GET /api/account-status only ever reads it, so
// reading never waits on a CLI.
export const SNAPSHOT_PATH = ACCOUNT_STATUS_PATH;

export type { AccountStatusTrigger as SweepTrigger } from '../contract/accountStatus.js';
import type { AccountStatusTrigger as SweepTrigger } from '../contract/accountStatus.js';

export type Snapshot = {
  version: 1;
  sweptAt: string;
  trigger: SweepTrigger;
  // Contract v1's name (until v2): another account source than the native
  // one works and every source answered.
  janusAvailable: boolean;
  // Every account source answered; absent from a snapshot written before it.
  sourcesComplete?: boolean;
  accounts: AccountStatus[];
};

export async function readSnapshot(file = SNAPSHOT_PATH): Promise<Snapshot | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<Snapshot>;
    if (parsed.version !== 1 || typeof parsed.sweptAt !== 'string' || !Array.isArray(parsed.accounts)) return null;
    return parsed as Snapshot;
  } catch {
    return null;
  }
}

// tmp + rename: a reader never sees a half-written file.
export async function writeSnapshot(snapshot: Snapshot, file = SNAPSHOT_PATH): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
}

// A transient failure (timeout, CLI hiccup) must not blank out an account's
// last good numbers: keep them, flag them stale, and carry the new error.
// Definitive answers — logged out, not installed, unsupported — replace
// the old reading outright.
// Each window keeps when it was read (windows.ts): the kept ones their own
// time, not the failed attempt's (the account's fetchedAt).
export function mergeAccount(next: AccountStatus, previous: AccountStatus | undefined): AccountStatus {
  if (next.state === 'ok') return { ...next, windows: stampWindows(next.windows, next.fetchedAt, next.method), lastSuccessAt: next.fetchedAt, stale: false };
  if (next.state === 'error' && previous && previous.lastSuccessAt && previous.windows.length > 0) {
    return {
      ...previous,
      windows: accountWindows(previous),
      state: 'ok',
      stale: true,
      error: next.error,
      problem: next.problem ?? null,
      fetchedAt: next.fetchedAt,
      // Read from a file apart from the probe: the new reading stands.
      login: next.login,
    };
  }
  return { ...next, lastSuccessAt: previous?.lastSuccessAt ?? null, stale: false };
}

const newer = (a: AccountStatus | undefined, b: AccountStatus): a is AccountStatus => !!a && Date.parse(a.fetchedAt) > Date.parse(b.fetchedAt);

// A sweep's readings, each account's merged with what was there. One read
// after it (an account checked on its own after a login while the sweep
// ran) stays: a reading never replaces a newer one.
export function mergeSnapshot(
  accounts: AccountStatus[], previous: Snapshot | null, meta: Omit<Snapshot, 'version' | 'accounts'>,
): Snapshot {
  const before = new Map((previous?.accounts ?? []).map((a) => [a.id, a]));
  return { version: 1, ...meta, accounts: accounts.map((a) => { const old = before.get(a.id); return newer(old, a) ? old : mergeAccount(a, old); }) };
}

/**
 * One account's reading merged into the snapshot, every other account and
 * the sweep's own fields as they were (in place, or added at the end).
 * Without a snapshot yet, one of its own.
 */
export function mergeOne(account: AccountStatus, previous: Snapshot | null, now: string): Snapshot {
  const base: Snapshot = previous ?? { version: 1, sweptAt: now, trigger: 'manual', janusAvailable: false, accounts: [] };
  const old = base.accounts.find((a) => a.id === account.id);
  const merged = newer(old, account) ? old : mergeAccount(account, old);
  return { ...base, accounts: old ? base.accounts.map((a) => (a.id === account.id ? merged : a)) : [...base.accounts, merged] };
}
