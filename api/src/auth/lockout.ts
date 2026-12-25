import { GLOBAL_MAX_LOGIN_FAILURES, LOGIN_LOCKOUT_MS, MAX_LOGIN_ATTEMPTS } from '../config.js';

// How many wrong logins are let through: counted per source and in total.
// Knows sources only as names (index.ts loginSource says who is who).

// A direct request from this computer: a bucket of its own that never counts
// toward the global limit (recordLoginFailure), so nothing on this computer (a
// web page posting to 127.0.0.1) can lock out every other device, and no
// guesser elsewhere can lock out the person at it.
export const LOCAL_LOGIN_SOURCE = 'this-computer';

// scrypt already makes each guess slow, but that only throttles a single
// request's latency — nothing stopped a script from firing many guesses in
// parallel. A per-source lockout after repeated failures closes that gap
// without needing anything external (Redis, etc.) for a single-instance
// tool. Keyed by whatever the caller considers "the source" (routes/auth.ts
// passes loginSource) — behind a relay that names no client, that may collapse to one
// shared value for every real client, which only makes the lockout more
// conservative, never less safe.
const loginAttempts = new Map<string, { count: number; lockedUntil: number; lastFailure: number }>();

// Every failure in the last LOGIN_LOCKOUT_MS, whatever its source. A
// source is only an IP address, and someone with many of them (a botnet, a
// cloud account, IPv6 ranges) gets MAX_LOGIN_ATTEMPTS per address; this
// caps the total. Once it's full, every login waits until enough failures
// age out of the window — the owner too, briefly, which is the price of
// not letting a distributed guesser through.
let recentFailures: { at: number; source: string }[] = [];

// Drops what can no longer matter: failures older than the window from the
// global list, and sources that never reached the lockout and haven't
// failed within the window (without this, one wrong guess from each of
// many addresses would grow the map forever). Expired lockouts go too.
function pruneLoginAttempts(now: number): void {
  const since = now - LOGIN_LOCKOUT_MS;
  recentFailures = recentFailures.filter((failure) => failure.at > since);
  for (const [source, entry] of loginAttempts) {
    const stale = entry.lockedUntil === 0 ? entry.lastFailure <= since : entry.lockedUntil <= now;
    if (stale) loginAttempts.delete(source);
  }
}

export function __loginAttemptSourcesForTests(): number {
  return loginAttempts.size;
}

export function isLoginLocked(source: string): boolean {
  pruneLoginAttempts(Date.now());
  // This computer only ever meets its own limit (LOCAL_LOGIN_SOURCE).
  if (source !== LOCAL_LOGIN_SOURCE && recentFailures.length >= GLOBAL_MAX_LOGIN_FAILURES) return true;
  const entry = loginAttempts.get(source);
  if (!entry) return false;
  // Not locked yet (still under MAX_LOGIN_ATTEMPTS) — lockedUntil is still
  // its 0 default, which is always "in the past". Must NOT fall through to
  // the expired-lockout cleanup below: routes/auth.ts calls isLoginLocked
  // on every request before recordLoginFailure, so deleting the entry here
  // would wipe the in-progress failure count on every single attempt and
  // the lockout would never actually engage.
  if (entry.lockedUntil === 0) return false;
  if (Date.now() < entry.lockedUntil) return true;
  loginAttempts.delete(source); // lockout expired — start counting fresh
  return false;
}

export function recordLoginFailure(source: string): void {
  const now = Date.now();
  pruneLoginAttempts(now);
  const entry = loginAttempts.get(source) ?? { count: 0, lockedUntil: 0, lastFailure: now };
  entry.count += 1;
  entry.lastFailure = now;
  if (entry.count >= MAX_LOGIN_ATTEMPTS) entry.lockedUntil = now + LOGIN_LOCKOUT_MS;
  loginAttempts.set(source, entry);
  if (source !== LOCAL_LOGIN_SOURCE) recentFailures.push({ at: now, source });
}

// Also takes back this source's failures from the global count:
// routes/auth.ts charges a login attempt as a failure before verifying it
// (see there), so a correct password must undo its own charge — and the
// owner's earlier typos from the same place were never an attack.
export function recordLoginSuccess(source: string): void {
  loginAttempts.delete(source);
  recentFailures = recentFailures.filter((failure) => failure.source !== source);
}
