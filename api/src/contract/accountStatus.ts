// Every account's usage and login as both sides read them (GET
// /account-status, POST /account-status/refresh, an account's login again):
// the API's account-status/ writes these and the web app reads them
// (docs/reference/account-status.md).

/** How often the host reads every account's usage, on the quarter hour (api/src/account-status/index.ts). */
export const QUOTA_SWEEP_INTERVAL_MS = 15 * 60_000;
/** A window read longer ago than this is old (舊): two sweeps missed. */
export const QUOTA_STALE_AFTER_MS = 2 * QUOTA_SWEEP_INTERVAL_MS;

export type AccountState = 'ok' | 'unauthenticated' | 'not_installed' | 'unsupported' | 'error';

/**
 * Why the last attempt to read an account's usage gave nothing, for the app
 * to say and to offer what helps (2026-12-24):
 *   signed_out      the CLI has no login
 *   not_installed   the CLI isn't there
 *   no_quota        this kind of account has none to read (an API key)
 *   timed_out       the CLI didn't answer in time
 *   no_answer       the CLI ended without giving its usage
 *   unreadable      it answered in a form this Hestia can't read (a new CLI version)
 */
export const ACCOUNT_PROBLEM_CODES = ['signed_out', 'not_installed', 'no_quota', 'timed_out', 'no_answer', 'unreadable'] as const;
export type AccountProblemCode = (typeof ACCOUNT_PROBLEM_CODES)[number];
export type AccountProblem = {
  code: AccountProblemCode;
  /** The CLI's version when it failed; null when unknown. */
  cliVersion: string | null;
};

export type UsageWindow = {
  // 'five_hour' | 'seven_day' | provider-specific extras
  id: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowMinutes: number | null;
  // ISO; null when the CLI didn't say or it couldn't be parsed.
  resetsAt: string | null;
  // The CLI's own wording, kept for display and debugging.
  resetsText: string | null;
  // When this window's numbers were read and by which reading
  // (account-status/windows.ts): each window has its own, so one carried
  // from an older reading keeps its own time. Absent only in a snapshot
  // written before 2026-12-11; a report always has them.
  observedAt?: string;
  source?: AccountStatus['method'];
  // Its reset has passed since it was read: how much of the new window is
  // used isn't known until it is read again (usedPercent 0 meanwhile).
  resetPassed?: boolean;
};

/**
 * When the account's login runs out, as of the reading (`state` is
 * recomputed on every read). `unknown`: the CLI keeps it somewhere the API
 * can't read (macOS Keychain) or not at all.
 */
export type LoginExpiryState = 'ok' | 'expiring' | 'expired' | 'unknown';
export type LoginExpiry = { expiresAt: string | null; state: LoginExpiryState };

export type Credits = { hasCredits: boolean; unlimited: boolean; balance: string | null };

/** 'native' (the CLI's own default account), or the opaque id of the account source that has it. */
export type AccountSource = 'native' | (string & {});

export type AccountStatus = {
  id: string;
  provider: string;
  name: string;
  label?: string;
  source: AccountSource;
  state: AccountState;
  // claude-statusline: what Claude Code told its status line while someone worked (usage-statusline/).
  method: 'codex-app-server' | 'claude-cli-usage' | 'claude-statusline' | 'agy-cli-usage' | null;
  identity: { email: string | null; plan: string | null };
  windows: UsageWindow[];
  credits: Credits | null;
  // The host's own wording of a failure, for its log and apps older than `problem`.
  error: string | null;
  // The latest attempt's failure, also while older numbers are shown
  // (`stale`); null after one that worked. Absent from a host or a snapshot
  // older than 2026-12-24.
  problem?: AccountProblem | null;
  fetchedAt: string;
  // null: the provider has no login expiry the API can read (only Claude does).
  login: LoginExpiry | null;
  // When this account's windows were last read successfully, and whether
  // the latest attempt failed so the numbers shown are that older reading.
  lastSuccessAt: string | null;
  stale: boolean;
};

export type AccountStatusTrigger = 'schedule' | 'startup' | 'view' | 'manual';

export type AccountStatusReport = {
  accounts: AccountStatus[];
  // Contract v1's name for sourcesComplete, for apps older than it (until v2).
  janusAvailable: boolean;
  // Every account source answered, so the list is whole (a snapshot from
  // before it counts as whole).
  sourcesComplete: boolean;
  // Accounts being checked again right now, one by one after a login: until
  // an id leaves this list, its entry is from before the login.
  checking: string[];
  // When the snapshot was written.
  fetchedAt: string | null;
  trigger: AccountStatusTrigger | null;
  sweeping: boolean;
};

// Logging an account in again (capability account_login): the CLI's own
// login runs on the host; the app shows its sign-in link and relays the
// code the sign-in page gives back.
export type AccountLoginStart = { loginId: string; url: string; state: 'awaiting_code'; expectedEmail: string | null };
export type AccountLoginOutcome = 'succeeded' | 'invalid_code' | 'failed';
export type AccountLoginResult = { state: AccountLoginOutcome; email: string | null; emailMatches: boolean | null };
