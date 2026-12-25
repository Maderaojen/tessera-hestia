import os from 'node:os';
import type { AccountStatus, UsageWindow } from '../account-readers/types.js';

// The one place an account's usage windows are put together from more than
// one reading (the CLI's own probe, a usage source such as usage-statusline/):
// each window keeps when it was read (`observedAt`) and by which reading
// (`source`), and windows are merged one by one by that time, so a window
// carried over from an older reading never passes for a newer one.
//
// The status line's `rate_limits` and `/usage` were seen to differ on the
// same weekly window (87% against 99%, a minute apart, 2026-12-11;
// docs/reference/cli-version-alignment.md). Until they are known to agree,
// a reading differing from the probe's by more than `sourceMismatchPoints`
// doesn't replace it; the probe's stands and `quota.source-mismatch` is
// logged with both values.

export const QUOTA_WINDOW_TUNING = {
  /** Percentage points two readings of the same window may differ by and still count as the same. */
  sourceMismatchPoints: 5,
  /** Two windows whose resets are this far apart are different periods, not two readings of one. */
  samePeriodWithinMs: 60 * 60_000,
} as const;

type Method = AccountStatus['method'];

/** `windows` with the reading they came from, a window that already has one kept as it is. */
export function stampWindows(windows: readonly UsageWindow[], observedAt: string, source: Method): UsageWindow[] {
  return windows.map((window) => ({ ...window, observedAt: window.observedAt ?? observedAt, source: window.source ?? source }));
}

/** The account's windows, each with its reading: one written before windows had their own takes the account's last success. */
export function accountWindows(account: AccountStatus): UsageWindow[] {
  return stampWindows(account.windows, account.lastSuccessAt ?? account.fetchedAt, account.method);
}

/**
 * Whether the window's period is over at `now`: its reset has passed, or,
 * with no reset known, a whole window has gone by since it was read. A
 * window of no known length and no reset is never over.
 */
export function windowPassed(window: UsageWindow, now: Date): boolean {
  if (window.resetsAt) {
    const at = Date.parse(window.resetsAt);
    return !Number.isNaN(at) && at <= now.getTime();
  }
  if (!window.windowMinutes || !window.observedAt) return false;
  return Date.parse(window.observedAt) + window.windowMinutes * 60_000 <= now.getTime();
}

/** The window as a report shows it at `now`: past its reset, marked so, with nothing of the old period's share. */
export function shownWindow(window: UsageWindow, now: Date): UsageWindow {
  return windowPassed(window, now) ? { ...window, usedPercent: 0, remainingPercent: 100, resetPassed: true } : window;
}

export type WindowMismatch = { id: string; kept: UsageWindow; other: UsageWindow };

const time = (window: UsageWindow) => Date.parse(window.observedAt ?? '') || 0;

function samePeriod(a: UsageWindow, b: UsageWindow): boolean {
  if (!a.resetsAt || !b.resetsAt) return true;
  return Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) <= QUOTA_WINDOW_TUNING.samePeriodWithinMs;
}

/**
 * `current` and `incoming` (both stamped) merged window by window: the newer
 * reading of each, except that a window from `secondary` (a usage source)
 * differing past the threshold from another reading of the same period
 * leaves that one standing (and is listed in `mismatches`). Order: the
 * current windows, then the new ones.
 */
export function mergeWindows(current: readonly UsageWindow[], incoming: readonly UsageWindow[], now: Date, secondary: Method): { windows: UsageWindow[]; mismatches: WindowMismatch[] } {
  const mismatches: WindowMismatch[] = [];
  const pick = (old: UsageWindow, next: UsageWindow): UsageWindow => {
    if (old.source !== next.source && (old.source === secondary || next.source === secondary)) {
      const [primary, other] = old.source === secondary ? [next, old] : [old, next];
      const live = !windowPassed(primary, now) && !windowPassed(other, now) && samePeriod(primary, other);
      // Use within one period only grows: a later reading above an earlier
      // one is the account being used, not a disagreement. Only one that
      // says less than an earlier (or as recent) reading of the other kind
      // contradicts it.
      const [earlier, later] = time(primary) <= time(other) ? [primary, other] : [other, primary];
      const contradicts = earlier.usedPercent - later.usedPercent > QUOTA_WINDOW_TUNING.sourceMismatchPoints
        || (time(primary) === time(other) && Math.abs(primary.usedPercent - other.usedPercent) > QUOTA_WINDOW_TUNING.sourceMismatchPoints);
      if (live && contradicts) {
        mismatches.push({ id: primary.id, kept: primary, other });
        return primary;
      }
    }
    return time(next) >= time(old) ? next : old;
  };
  const byId = new Map(incoming.map((window) => [window.id, window]));
  const windows = current.map((window) => { const next = byId.get(window.id); return next ? pick(window, next) : window; });
  return { windows: [...windows, ...incoming.filter((window) => !current.some((old) => old.id === window.id))], mismatches };
}

// The last mismatch logged per account and window: a report runs on every
// read, so the same disagreement is logged once, again when a value changes.
const logged = new Map<string, string>();

/** Logs each mismatch as `quota.source-mismatch` (window, both readings' values and times; no account or person). */
export function reportMismatches(accountId: string, provider: string, mismatches: readonly WindowMismatch[]): void {
  for (const { id, kept, other } of mismatches) {
    const line = `provider=${provider} window=${id} ${kept.source}=${kept.usedPercent}@${kept.observedAt} ${other.source}=${other.usedPercent}@${other.observedAt} kept=${kept.source}`;
    const key = `${accountId}\u0000${id}`;
    const values = `${kept.usedPercent}|${other.usedPercent}`;
    if (logged.get(key) === values) continue;
    logged.set(key, values);
    console.warn(`[account-status] quota.source-mismatch ${line} load1=${os.loadavg()[0]!.toFixed(2)}`);
  }
}

export function __resetWindowLogForTests(): void { logged.clear(); }
