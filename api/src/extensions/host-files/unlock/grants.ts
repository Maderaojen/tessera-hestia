import { randomBytes } from 'node:crypto';
import { foldPath } from '@maderaojen/fs-guard';
import { HOST_FILE_UNLOCK_LIMITS, type HostFileUnlockMethod } from '../../../contract/hostFileUnlock.js';

// What the unlock holds in memory (§6):
// the grants — one login, one path's realpath and (dev, ino), until a
// time — and the challenges a login has asked for, each good once, and
// the counts that rate-limit both. Nothing here is written to disk: a
// restart locks everything again and forgets every challenge.

export type UnlockGrant = {
  id: string;
  /** The login's digest (ModuleHost auth.granter's session). */
  login: string;
  path: string;
  /** foldPath of the realpath, as the read checks compare. */
  real: string;
  dev: bigint;
  ino: bigint;
  kind: 'file' | 'dir';
  expiresAt: number;
  method: HostFileUnlockMethod;
  device: string | null;
};

/** What the read checks ask: the grant for this login and realpath, if one is live. */
export type UnlockGrantLookup = {
  /** Whether the login has any live grant (a locked path is only looked further at when it does). */
  any(login: string | null): boolean;
  find(login: string | null, real: string, kind: 'file' | 'dir'): UnlockGrant | null;
};

export type UnlockGrants = UnlockGrantLookup & {
  add(grant: Omit<UnlockGrant, 'id' | 'real'> & { real: string }): UnlockGrant;
  list(): UnlockGrant[];
  remove(id: string): UnlockGrant | null;
  clear(): UnlockGrant[];
};

export function createUnlockGrants(now: () => number): UnlockGrants {
  const grants = new Map<string, UnlockGrant>();
  const live = () => {
    const at = now();
    for (const [id, grant] of grants) if (grant.expiresAt <= at) grants.delete(id);
    return [...grants.values()];
  };
  return {
    any: (login) => !!login && live().some((grant) => grant.login === login),
    find(login, real, kind) {
      if (!login) return null;
      const folded = foldPath(real);
      return live().find((grant) => grant.login === login && grant.kind === kind && grant.real === folded) ?? null;
    },
    add(grant) {
      // One grant per login and path: a new unlock replaces the old one.
      const real = foldPath(grant.real);
      for (const [id, old] of grants) if (old.login === grant.login && old.real === real && old.kind === grant.kind) grants.delete(id);
      const added = { ...grant, real, id: randomBytes(12).toString('base64url') };
      grants.set(added.id, added);
      return added;
    },
    list: () => live().sort((a, b) => a.expiresAt - b.expiresAt),
    remove(id) {
      const grant = grants.get(id) ?? null;
      grants.delete(id);
      return grant;
    },
    clear() {
      const all = live();
      grants.clear();
      return all;
    },
  };
}

export type UnlockChallenge = {
  challenge: string;
  login: string;
  purpose: 'unlock' | 'register';
  /** The path as asked (purpose unlock). */
  path: string | null;
  expiresAt: number;
};

export type UnlockChallenges = {
  /** A new challenge, or the seconds to wait when the login asked too often. */
  issue(login: string, purpose: 'unlock' | 'register', path: string | null): UnlockChallenge | { retryAfter: number };
  /** Takes the challenge (gone whatever comes next); null when unknown, expired or another login's. */
  take(login: string, challenge: unknown): UnlockChallenge | null;
};

export function createUnlockChallenges(now: () => number): UnlockChallenges {
  const challenges = new Map<string, UnlockChallenge>();
  const asked = new Map<string, number[]>();
  const sweep = (at: number) => {
    for (const [key, entry] of challenges) if (entry.expiresAt <= at) challenges.delete(key);
    for (const [login, times] of asked) {
      const kept = times.filter((time) => at - time < 60_000);
      if (kept.length) asked.set(login, kept);
      else asked.delete(login);
    }
  };
  return {
    issue(login, purpose, path) {
      const at = now();
      sweep(at);
      const times = asked.get(login) ?? [];
      if (times.length >= HOST_FILE_UNLOCK_LIMITS.challengesPerMinute) return { retryAfter: Math.max(1, Math.ceil((times[0] + 60_000 - at) / 1000)) };
      asked.set(login, [...times, at]);
      const mine = [...challenges.values()].filter((entry) => entry.login === login).sort((a, b) => a.expiresAt - b.expiresAt);
      for (const old of mine.slice(0, Math.max(0, mine.length - HOST_FILE_UNLOCK_LIMITS.challengesPerLogin + 1))) challenges.delete(old.challenge);
      const entry: UnlockChallenge = { challenge: randomBytes(32).toString('base64url'), login, purpose, path, expiresAt: at + HOST_FILE_UNLOCK_LIMITS.challengeTtlMs };
      challenges.set(entry.challenge, entry);
      return entry;
    },
    take(login, challenge) {
      if (typeof challenge !== 'string') return null;
      const entry = challenges.get(challenge);
      if (!entry) return null;
      challenges.delete(challenge);
      if (entry.login !== login || entry.expiresAt <= now()) return null;
      return entry;
    },
  };
}

/** Failed unlocks and registrations per login: HOST_FILE_UNLOCK_LIMITS.failures in its window, then a wait. */
export function createUnlockFailures(now: () => number) {
  const failures = new Map<string, number[]>();
  const recent = (login: string) => (failures.get(login) ?? []).filter((time) => now() - time < HOST_FILE_UNLOCK_LIMITS.failureWindowMs);
  return {
    /** Seconds to wait, or null when the login may try. */
    wait(login: string): number | null {
      const times = recent(login);
      failures.set(login, times);
      if (times.length < HOST_FILE_UNLOCK_LIMITS.failures) return null;
      return Math.max(1, Math.ceil((times[0] + HOST_FILE_UNLOCK_LIMITS.failureWindowMs - now()) / 1000));
    },
    failed(login: string): void {
      failures.set(login, [...recent(login), now()]);
    },
  };
}
