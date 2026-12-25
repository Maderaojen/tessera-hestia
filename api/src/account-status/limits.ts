import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import { ACCOUNT_LIMITS_PATH } from '../config.js';
import { quotaAccountIdFor } from '../accounts/quota-account.js';
import { parseHandover } from '../contract/handover.js';
import type { LaunchProfileSnapshot } from '../records/types.js';
import { oneAtATime } from '../contract/oneAtATime.js';
import { getAccountStatus } from './index.js';

// What is known of an account's headroom, for whoever picks an account to
// run on (a handoff's target, a branch line or a delegate, the CLI
// processor, starting a session again): how much of its 5-hour and 7-day
// windows is left, from the account-status snapshot; and whether it is over
// its usage limit, and until when, from a limit hit seen on it (recorded by
// whoever reads the hits: continuity). Kept until the reset passes.

// The windows a limit is measured on; per-model windows only matter to
// that model, which can't be told is the one in use.
export const LIMIT_WINDOWS: ReadonlySet<string> = new Set(['five_hour', 'seven_day']);

type LimitsState = { version: 1; accounts: Record<string, { limitedUntil: string }> };

const empty = (): LimitsState => ({ version: 1, accounts: {} });

function decode(raw: unknown): LimitsState {
  const accounts = (raw as Partial<LimitsState> | null)?.accounts;
  return { version: 1, accounts: accounts && typeof accounts === 'object' ? accounts : {} };
}

export type AccountLimits = {
  /** The account is over its limit until `until` (a hit's reset time); a time already past is ignored. */
  record(accountId: string, until: string): Promise<void>;
  /** When the account's limit resets, while it is over it; null otherwise. */
  limitedUntil(accountId: string): Promise<string | null>;
};

export function createAccountLimits(store: JsonFileStore<LimitsState>, now: () => Date = () => new Date()): AccountLimits {
  const serial = oneAtATime();
  const live = (until: string | undefined) => (until && Date.parse(until) > now().getTime() ? until : null);
  return {
    record: (accountId, until) => serial(async () => {
      if (!live(until)) return;
      const state = await store.load();
      for (const [id, { limitedUntil }] of Object.entries(state.accounts)) if (!live(limitedUntil)) delete state.accounts[id];
      state.accounts[accountId] = { limitedUntil: until };
      await store.save(state);
    }),
    limitedUntil: async (accountId) => live((await store.load()).accounts[accountId]?.limitedUntil),
  };
}

export const accountLimits = createAccountLimits(jsonFileStore({ path: ACCOUNT_LIMITS_PATH, empty, decode }));

/** The account-status entry whose quota a launch profile runs on, or null. */
export function accountOfProfile(profile: Pick<LaunchProfileSnapshot, 'provider' | 'runtimeId' | 'source' | 'profileName'>): string | null {
  return quotaAccountIdFor({ provider: profile.provider, runtimeId: profile.runtimeId ?? null, status: 'ready', launchProfile: profile });
}

/** How much of the account's 5-hour and 7-day windows is left (the lower); null when the snapshot can't say. */
export async function accountRemainingPercent(accountId: string): Promise<{ remainingPercent: number | null } | null> {
  const account = (await getAccountStatus()).accounts.find((candidate) => candidate.id === accountId);
  if (!account || (account.state !== 'ok' && !account.stale)) return null;
  const remaining = account.windows.filter((window) => LIMIT_WINDOWS.has(window.id)).map((window) => window.remainingPercent);
  return { remainingPercent: remaining.length ? Math.min(...remaining) : null };
}

/** When the account behind a saved launch profile is over its usage limit, the time it resets. */
export async function profileLimitedUntil(profile: LaunchProfileSnapshot): Promise<string | null> {
  const accountId = accountOfProfile(profile);
  return accountId ? accountLimits.limitedUntil(accountId) : null;
}

/**
 * What is known of the headroom of the account a launch profile runs on:
 * how much is left (accountRemainingPercent) and until when it is over its
 * limit; both null when the profile has no account, or what can't be read.
 */
export async function profileHeadroom(profile: Pick<LaunchProfileSnapshot, 'provider' | 'runtimeId' | 'source' | 'profileName'>): Promise<{ remainingPercent: number | null; limitedUntil: string | null }> {
  const accountId = accountOfProfile(profile);
  if (!accountId) return { remainingPercent: null, limitedUntil: null };
  const [quota, limitedUntil] = await Promise.all([
    accountRemainingPercent(accountId).catch(() => null),
    accountLimits.limitedUntil(accountId).catch(() => null),
  ]);
  return { remainingPercent: quota?.remainingPercent ?? null, limitedUntil };
}

/**
 * The launch profile a start the system makes runs on, of `profiles`
 * (contract/handover.ts): one named by its id as it is, while it is there;
 * `auto` / `auto:<provider>`, that CLI's profile whose account has the most
 * left (mostHeadroom). Null when none can run.
 */
export async function pickProfile<P extends Pick<LaunchProfileSnapshot, 'id' | 'provider' | 'runtimeId' | 'source' | 'profileName'>>(choice: string, profiles: readonly P[], now: Date): Promise<string | null> {
  const handover = parseHandover(choice);
  if (handover.kind === 'profile') return profiles.some((profile) => profile.id === handover.id) ? handover.id : null;
  const candidates = await Promise.all(profiles.filter((profile) => profile.provider === handover.provider)
    .map(async (profile) => ({ id: profile.id, provider: profile.provider, ...(await profileHeadroom(profile)) })));
  return mostHeadroom(candidates, handover.provider, now);
}

/** A launch profile as one to run on is picked by its headroom (mostHeadroom). */
export type HeadroomCandidate = { id: string; provider: string; remainingPercent: number | null; limitedUntil: string | null };

/**
 * Of `provider`'s profiles, the one whose account has the most left (ADR
 * 0107: the system's own delegations, 「先預設使用 claude 系列額度較多的，不是寫死」):
 * one over its limit is left out, an unknown headroom comes after every
 * known one, and a tie keeps their order. Null: none of that CLI can run. Pure.
 */
export function mostHeadroom(candidates: readonly HeadroomCandidate[], provider: string, now: Date): string | null {
  const usable = candidates.filter((each) => each.provider === provider && !(each.limitedUntil && Date.parse(each.limitedUntil) > now.getTime()));
  const known = usable.filter((each) => each.remainingPercent !== null);
  const best = known.reduce<HeadroomCandidate | null>((top, each) => (!top || each.remainingPercent! > top.remainingPercent! ? each : top), null);
  return (best ?? usable[0])?.id ?? null;
}
