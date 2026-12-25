import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { NATIVE_SOURCE } from '../accounts/ids.js';
import { hostPlatform } from '../host-platform/index.js';
import type { AccountRef, LoginExpiry } from './types.js';

// When a Claude account's login runs out (ADR 0028). The one exception to
// "不碰 token": the CLI keeps when its login (refresh token) expires next to
// the tokens themselves, in `<config dir>/.credentials.json`, and nothing
// official prints it ahead of time except the CLI's own banner three days
// before. So we read exactly one number from that file —
// `claudeAiOauth.refreshTokenExpiresAt` (ms since epoch) — and nothing else:
// every other field is dropped with the parse, never stored, logged,
// returned or written to the snapshot. Any failure is "unknown" with no
// error text, since a JSON parse error quotes the file's content.
//
// Verified with Claude Code 2.1.296 (docs/reference/cli-version-alignment.md):
// the CLI warns "Your login expires in N day(s) · run /login to renew" when
// this is within three days and not yet passed; refreshing the access token
// doesn't move it, only a new login does.
//
// macOS: the CLI keeps the login in the Keychain instead, and a
// `.credentials.json` there is an older copy (from before, or a fallback
// write) that a new login doesn't touch — reading it said "expired" right
// after logging in again (Claude Code 2.1.325, 2026-11-19). The Keychain's
// secret is never read (it is the tokens); only when its item last changed
// (host-platform keychain, attributes only). When the item changed after
// the file, the file is left over and the expiry is unknown; when the file
// is newer, the CLI fell back to it and it still counts.

const DAY_MS = 86_400_000;
/** The CLI's own warning window: within this, a login is `expiring`. */
export const LOGIN_EXPIRING_WITHIN_MS = 3 * DAY_MS;

export const CLAUDE_CREDENTIALS_FILE = '.credentials.json';

/** Claude Code's Keychain item for its default config folder (no CLAUDE_CONFIG_DIR). */
export const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials';

/**
 * The Keychain item Claude Code keeps this account's login in: the bare
 * name for the native default (CLAUDE_CONFIG_DIR unset), and for an account
 * with its own CLAUDE_CONFIG_DIR (its home) the name plus the first 8 hex
 * of sha256 of that path. Not documented by Claude Code: seen on the items
 * 2.1.325 made (docs/reference/cli-version-alignment.md); a wrong name only
 * finds no item, which keeps the file's reading.
 */
export function claudeKeychainService(account: Pick<AccountRef, 'source' | 'home'>): string {
  if (account.source === NATIVE_SOURCE) return CLAUDE_KEYCHAIN_SERVICE;
  return `${CLAUDE_KEYCHAIN_SERVICE}-${createHash('sha256').update(account.home).digest('hex').slice(0, 8)}`;
}

export type LoginExpiryDeps = {
  /** When the Keychain item last changed (epoch ms); null when there is none. */
  keychainModifiedAt?: (service: string) => Promise<number | null>;
};

/**
 * `claudeAiOauth.refreshTokenExpiresAt` of the account's config dir, or
 * null when the file or the field isn't there, can't be read, or is older
 * than the account's Keychain item (macOS: a left-over copy). The
 * account's home is its config dir: `~/.claude` for the native default,
 * the home its source gave for another.
 */
export async function readClaudeLoginExpiry(account: Pick<AccountRef, 'source' | 'home'>, deps: LoginExpiryDeps = {}): Promise<number | null> {
  const file = path.join(account.home, CLAUDE_CREDENTIALS_FILE);
  try {
    const { mtimeMs } = await stat(file);
    const expiresAt = refreshExpiryFromCredentials(await readFile(file, 'utf8'));
    if (expiresAt === null) return null;
    const keychainModifiedAt = deps.keychainModifiedAt ?? ((service: string) => hostPlatform().keychain.itemModifiedAt(service));
    const itemChangedAt = await keychainModifiedAt(claudeKeychainService(account));
    // mdat is to the second: the file is older only when written before that second began.
    return itemChangedAt !== null && mtimeMs < itemChangedAt ? null : expiresAt;
  } catch {
    return null;
  }
}

/** The one field, out of the credentials file's text. Never throws. */
export function refreshExpiryFromCredentials(text: string): number | null {
  let value: unknown;
  try {
    const parsed = JSON.parse(text) as { claudeAiOauth?: { refreshTokenExpiresAt?: unknown } } | null;
    value = parsed?.claudeAiOauth?.refreshTokenExpiresAt;
  } catch {
    return null;
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** The reading as the API shows it, its state as of `now`. */
export function loginExpiryAt(expiresAtMs: number | null, now: Date = new Date()): LoginExpiry {
  if (expiresAtMs === null || !Number.isFinite(expiresAtMs)) return { expiresAt: null, state: 'unknown' };
  const left = expiresAtMs - now.getTime();
  const state = left <= 0 ? 'expired' : left <= LOGIN_EXPIRING_WITHIN_MS ? 'expiring' : 'ok';
  return { expiresAt: new Date(expiresAtMs).toISOString(), state };
}

/** A stored reading's state again as of `now` (it changes with time alone). */
export function refreshLoginState(login: LoginExpiry | null | undefined, now: Date = new Date()): LoginExpiry | null {
  if (!login) return null;
  return loginExpiryAt(login.expiresAt ? Date.parse(login.expiresAt) : null, now);
}
