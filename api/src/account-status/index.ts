import { answerRegistry } from '../answer-registry/index.js';
import { accountRuntimeFor } from '../runtimes/index.js';
import { commandOnPath, listAccounts } from './accounts.js';
import { loginExpiryAt, refreshLoginState } from '../account-readers/login-expiry.js';
import { mergeOne, mergeSnapshot, readSnapshot, writeSnapshot, type Snapshot, type SweepTrigger } from './snapshot.js';
import { failReading, readCliVersion } from '../account-readers/problem.js';
import { baseStatus, type AccountRef, type AccountStatus, type UsageWindow } from '../account-readers/types.js';
import { t } from '../i18n/index.js';
import os from 'node:os';
import { accountWindows, mergeWindows, reportMismatches, shownWindow } from './windows.js';

// A sweep probes every account (one at a time — each Claude probe starts a
// CLI) and writes the snapshot file. It runs on the quarter hour, on
// startup when the file is stale, when the sidebar is opened on data older
// than VIEW_REFRESH_AFTER_MS, and on a manual refresh. Only one runs at a
// time; a caller arriving mid-sweep shares it.
export const SCHEDULE_INTERVAL_MS = QUOTA_SWEEP_INTERVAL_MS;
export const VIEW_REFRESH_AFTER_MS = 5 * 60_000;

export type { AccountStatusReport } from '../contract/accountStatus.js';
import { QUOTA_SWEEP_INTERVAL_MS, type AccountStatusReport } from '../contract/accountStatus.js';

/**
 * `previous`: the account's reading in the snapshot, when there is one.
 * `cliOnly`: the CLI's own probe whatever a usage source has (a refresh the
 * person asked for with ↻).
 */
export type Prober = (account: AccountRef, previous?: AccountStatus, options?: { cliOnly?: boolean }) => Promise<AccountStatus>;

/**
 * Another way than the CLI's own probe to know an account's usage (a
 * module's, e.g. usage-statusline/: what the CLI tells its status line while
 * someone works). With none registered, every reading is the probe's. Its
 * windows are merged with the probe's one by one (windows.ts): where the two
 * disagree, the probe's stand.
 */
export type UsageSource = {
  provider: string;
  /** The `method` (and window `source`) its readings carry. */
  method: AccountStatus['method'];
  /** A reading that makes the probe unneeded now, or null to probe. */
  instead(account: AccountRef, previous: AccountStatus | undefined, now: Date): Promise<AccountStatus | null>;
  /** The probe gave a reading for the account. */
  probed(account: AccountRef, status: AccountStatus, now: Date): Promise<void>;
  /** Windows the source has for the account at `home` newer than `since`, and when it got them; null when none. */
  newer(home: string, since: string, now: Date): Promise<{ at: string; windows: UsageWindow[] } | null>;
};
const usageSources = answerRegistry<UsageSource>();

/** Adds `source` until the returned function is called. */
export function addUsageSource(source: UsageSource): () => void {
  return usageSources.add(source);
}

const sourceFor = (provider: string) => usageSources.all().find((source) => source.provider === provider);

export async function probeAccount(account: AccountRef, previous?: AccountStatus, { now = new Date(), cliOnly = false }: { now?: Date; cliOnly?: boolean } = {}): Promise<AccountStatus> {
  const support = accountRuntimeFor(account.provider)?.accountStatus;
  const source = sourceFor(account.provider);
  const installed = await commandOnPath(account.launch[0], account.env.PATH);
  const instead = installed && support && source && !cliOnly ? await source.instead(account, previous, now).catch(() => null) : null;
  const status: AccountStatus = !installed
    ? failReading(baseStatus(account), 'not_installed', t('account.probe.commandNotFound', { command: account.launch[0] }))
    : instead ?? (support ? await support.probe(account)
      : failReading(baseStatus(account), 'no_quota', t('account.probe.unsupported')));
  // Which version it was: a CLI that changed is told from a passing failure.
  if (status.state === 'error' && status.problem) status.problem = { ...status.problem, cliVersion: await readCliVersion(account) };
  if (!instead && source && status.state === 'ok') await source.probed(account, status, now).catch(() => undefined);
  // Read apart from the CLI (a file read), so it's there even when the
  // probe failed or the CLI asks for a login.
  status.login = support?.readLoginExpiry ? loginExpiryAt(await support.readLoginExpiry(account)) : null;
  return status;
}

export type SweepDeps = {
  list: () => Promise<{ accounts: AccountRef[]; janusAvailable: boolean; sourcesComplete?: boolean }>;
  probe: Prober;
  read: () => Promise<Snapshot | null>;
  write: (snapshot: Snapshot) => Promise<void>;
  now: () => Date;
};

const defaultDeps: SweepDeps = { list: listAccounts, probe: (account, previous, options) => probeAccount(account, previous, options), read: readSnapshot, write: writeSnapshot, now: () => new Date() };

// Each account's home from the last listing: where a usage source looks for newer windows.
const homes = new Map<string, string>();
function rememberHomes(accounts: readonly AccountRef[]): void {
  for (const account of accounts) homes.set(account.id, account.home);
}

/**
 * A probe, its failure logged as `quota.read-failed` with why, the CLI's
 * version, how long it took and the host's load (a busy host told apart from a CLI that changed); the
 * old numbers are kept meanwhile (snapshot.ts mergeAccount). No account or
 * person in the line.
 */
async function timedProbe(deps: SweepDeps, account: AccountRef, previous: AccountStatus | undefined, options?: { cliOnly?: boolean }): Promise<AccountStatus> {
  const started = Date.now();
  const status = await deps.probe(account, previous, options);
  if (status.state === 'error') console.warn(`[account-status] quota.read-failed provider=${account.provider} method=${status.method ?? 'none'} problem=${status.problem?.code ?? 'unknown'} cli=${status.problem?.cliVersion ?? 'unknown'} ms=${Date.now() - started} load1=${os.loadavg()[0]!.toFixed(2)}`);
  return status;
}

let running: Promise<Snapshot> | null = null;
// Sweeps asked for and not yet started (refreshAfterLogin waits for the
// one under way first): they count as sweeping, so a client polling
// `sweeping` doesn't stop in the gap between the two.
let queued = 0;
const checking = new Set<string>();
// Every read-change-write of the snapshot, one at a time: a one-account
// merge and a sweep's write never undo each other.
let writing: Promise<unknown> = Promise.resolve();

function updateSnapshot<T>(deps: SweepDeps, change: (previous: Snapshot | null) => { snapshot: Snapshot | null; value: T }): Promise<T> {
  const next = writing.then(async () => {
    const { snapshot, value } = change(await deps.read());
    if (snapshot) await deps.write(snapshot);
    return value;
  });
  writing = next.catch(() => undefined);
  return next;
}

export function isSweeping(): boolean {
  return running !== null || queued > 0;
}

export function sweep(trigger: SweepTrigger, deps: SweepDeps = defaultDeps): Promise<Snapshot> {
  if (!running) {
    running = (async () => {
      const { accounts, janusAvailable, sourcesComplete = true } = await deps.list();
      rememberHomes(accounts);
      const before = await deps.read().catch(() => null);
      const results: AccountStatus[] = [];
      for (const account of accounts) results.push(await timedProbe(deps, account, before?.accounts.find((a) => a.id === account.id), { cliOnly: trigger === 'manual' }));
      // Read when writing: an account checked on its own meanwhile (after a
      // login) keeps that newer reading (mergeSnapshot).
      return updateSnapshot(deps, (previous) => {
        const snapshot = mergeSnapshot(results, previous, { sweptAt: deps.now().toISOString(), trigger, janusAvailable, sourcesComplete });
        return { snapshot, value: snapshot };
      });
    })().finally(() => { running = null; });
  }
  return running;
}

/**
 * Probes one account and merges it into the snapshot, the others left as
 * they are; while it runs the account is in the report's `checking`. An
 * account no source lists any more is left out. Null: nothing written.
 */
export async function probeOne(accountId: string, deps: SweepDeps = defaultDeps): Promise<Snapshot | null> {
  checking.add(accountId);
  try {
    const listed = (await deps.list()).accounts;
    rememberHomes(listed);
    const account = listed.find((candidate) => candidate.id === accountId);
    if (!account) return null;
    const status = await timedProbe(deps, account, (await deps.read().catch(() => null))?.accounts.find((a) => a.id === account.id));
    return await updateSnapshot(deps, (previous) => {
      const snapshot = mergeOne(status, previous, deps.now().toISOString());
      return { snapshot, value: snapshot };
    });
  } finally {
    checking.delete(accountId);
  }
}

// A login's state moves with the clock alone, so it is worked out again on
// every read (a snapshot written before `login` existed has none).
function report(snapshot: Snapshot | null, now: Date = new Date()): AccountStatusReport {
  return {
    // Each window with its own reading, and one past its reset shown as reset (windows.ts).
    accounts: (snapshot?.accounts ?? []).map((account) => ({ ...account, windows: accountWindows(account).map((window) => shownWindow(window, now)), login: refreshLoginState(account.login, now) })),
    janusAvailable: snapshot?.janusAvailable ?? false,
    sourcesComplete: snapshot?.sourcesComplete ?? true,
    checking: [...checking],
    fetchedAt: snapshot?.sweptAt ?? null,
    trigger: snapshot?.trigger ?? null,
    sweeping: isSweeping(),
  };
}

// A usage source's windows newer than a window of the snapshot's (someone
// is working in that account right now) merged in window by window
// (windows.ts: each keeps its own time; where the source disagrees with the
// probe, the probe's stands); read on every report, nothing written.
async function withNewer(snapshot: Snapshot | null, now: Date): Promise<Snapshot | null> {
  if (!snapshot || usageSources.all().length === 0) return snapshot;
  const accounts = await Promise.all(snapshot.accounts.map(async (account) => {
    const source = sourceFor(account.provider);
    const home = homes.get(account.id);
    if (!source || !home || account.state !== 'ok') return account;
    const current = accountWindows(account);
    const oldest = current.reduce((at, window) => (window.observedAt! < at ? window.observedAt! : at), account.fetchedAt);
    const newer = await source.newer(home, oldest, now).catch(() => null);
    if (!newer || newer.windows.length === 0) return account;
    const { windows, mismatches } = mergeWindows(current, newer.windows, now, source.method);
    reportMismatches(account.id, account.provider, mismatches);
    return { ...account, windows };
  }));
  return { ...snapshot, accounts };
}

export async function getAccountStatus(deps: SweepDeps = defaultDeps): Promise<AccountStatusReport> {
  const now = deps.now();
  return report(await withNewer(await deps.read(), now), now);
}

function startInBackground(trigger: SweepTrigger, deps: SweepDeps): void {
  sweep(trigger, deps).catch((error: unknown) => {
    console.warn(`[account-status] ${trigger} sweep failed: ${(error as Error).message}`);
  });
}

// Sidebar view / ↻. A view only re-probes data older than
// VIEW_REFRESH_AFTER_MS; manual always does. Never waits for the sweep —
// the caller polls GET until `sweeping` clears (a full sweep can take
// longer than a proxied request should stay open).
export async function requestRefresh(force: boolean, deps: SweepDeps = defaultDeps): Promise<AccountStatusReport> {
  const snapshot = await deps.read();
  const age = snapshot ? deps.now().getTime() - Date.parse(snapshot.sweptAt) : Infinity;
  if (force || !(age < VIEW_REFRESH_AFTER_MS)) startInBackground(force ? 'manual' : 'view', deps);
  return report(await withNewer(snapshot, deps.now()), deps.now());
}

// After an account logged in again (login.ts, a device login): that
// account first, on its own (a whole sweep runs a CLI per account, ~18 s
// here, and the new account isn't in the snapshot until then), then a
// sweep that starts after the login, never one already under way that may
// have read the account before it. Without an id, only the sweep.
export function refreshAfterLogin(accountId?: string | null, deps: SweepDeps = defaultDeps): Promise<Snapshot> {
  queued++;
  const one = accountId ? probeOne(accountId, deps).catch((error: unknown) => {
    console.warn(`[account-status] probe after login failed: ${(error as Error).message}`);
  }) : Promise.resolve();
  return one
    .then(() => (running ? running.catch(() => undefined) : undefined))
    .then(() => {
      const next = sweep('manual', deps);
      queued--;
      return next;
    }, (error: unknown) => { queued--; throw error; });
}

// Next :00 / :15 / :30 / :45 strictly after `now`.
export function msUntilNextQuarter(now: Date): number {
  const next = Math.floor(now.getTime() / SCHEDULE_INTERVAL_MS) * SCHEDULE_INTERVAL_MS + SCHEDULE_INTERVAL_MS;
  return next - now.getTime();
}

let scheduleTimer: ReturnType<typeof setTimeout> | null = null;

export async function startAccountStatusSchedule(deps: SweepDeps = defaultDeps): Promise<void> {
  // The homes a usage source is looked up by, before the first sweep (one may not run at start).
  if (usageSources.all().length > 0) void deps.list().then(({ accounts }) => rememberHomes(accounts), () => undefined);
  const snapshot = await deps.read();
  const age = snapshot ? deps.now().getTime() - Date.parse(snapshot.sweptAt) : Infinity;
  if (!(age < SCHEDULE_INTERVAL_MS)) startInBackground('startup', deps);
  const arm = () => {
    scheduleTimer = setTimeout(() => {
      startInBackground('schedule', deps);
      arm();
    }, msUntilNextQuarter(deps.now()));
    scheduleTimer.unref?.();
  };
  arm();
}

export function stopAccountStatusSchedule(): void {
  if (scheduleTimer) clearTimeout(scheduleTimer);
  scheduleTimer = null;
}

export function __resetAccountStatusForTests(): void { homes.clear(); running = null; queued = 0; checking.clear(); writing = Promise.resolve(); stopAccountStatusSchedule(); }
