import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addUsageSource, type UsageSource } from '../account-status/index.js';
import { readClaudeIdentity } from '../account-readers/claude.js';
import { baseStatus, usageWindow, type AccountStatus, type UsageWindow } from '../account-readers/types.js';
import { accountWindows, mergeWindows, reportMismatches, stampWindows } from '../account-status/windows.js';
import { USAGE_STATUSLINE_DIR } from '../config.js';
import { t } from '../i18n/index.js';
import { addLaunchSettings } from '../runtimes/launch-settings.js';
import { markProbed, probedAt, readRecord, type StatuslineRecord } from './record.js';

// A Claude account's usage from what Claude Code tells its status line while
// someone works in a launch Hestia started (Claude Code's documented status
// line input, `rate_limits`; record.ts), instead of asking the CLI its
// `/usage` (account-readers/claude.ts).
//
//   claude-statusline.ts  the status line process Claude Code runs (keeps the
//                         numbers, then runs the person's own status line)
//   record.ts             the file per account, read back here
//
// Hooks into: runtimes/launch-settings.ts (adds the status line to every
// Claude Code launch's --settings) and account-status/ (addUsageSource):
//   - a report shows the status line's five-hour and weekly numbers when they
//     are newer than the last reading of that window;
//   - a sweep skips `/usage` for an account the status line spoke
//     for in the last FRESH_MS, as long as `/usage` itself answered within
//     PROBE_AT_LEAST_EVERY_MS (it alone has the per-model weekly windows,
//     carried over meanwhile).
// Every window keeps when it was read (account-status/windows.ts): one the
// status line didn't give keeps its own, older time. The status line's
// numbers and `/usage` were seen to differ on the same week (87% against
// 99%, 2026-12-11): where they differ past the threshold, `/usage` stands
// and the sweep asks it again instead.
// Only Claude Code launches Hestia starts: one the person started themselves,
// or adopted from another tmux, has no such status line and is probed as
// before. Removing it: drop the registration in main.ts; every reading is the
// probe's again, and the person's own status line is theirs alone.

/** The built process (dist/src/usage-statusline/…js); none when run from source, so nothing is added. */
const STATUSLINE_FILE = fileURLToPath(new URL('./claude-statusline.js', import.meta.url));
/** A status line reading this recent stands in for `/usage` (one sweep's interval). */
export const FRESH_MS = 15 * 60_000;
/** `/usage` still answers at least this often (the per-model weekly windows). */
export const PROBE_AT_LEAST_EVERY_MS = 60 * 60_000;

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** Claude Code's settings carrying Hestia's status line; null when it isn't built. */
export function claudeStatuslineSettings(dir: string, file = STATUSLINE_FILE, node = process.execPath): Record<string, unknown> | null {
  if (!existsSync(file)) return null;
  return { statusLine: { type: 'command', command: [node, file, dir].map(quote).join(' ') } };
}

const METHOD = 'claude-statusline' as const;

/** The record's windows still running at `now`, as the account's windows, each read when the record was written. */
export function recordWindows(record: StatuslineRecord, now: Date): UsageWindow[] {
  const windows: UsageWindow[] = [];
  const running = (resetsAt: string) => Date.parse(resetsAt) > now.getTime();
  if (record.fiveHour && running(record.fiveHour.resetsAt)) windows.push(usageWindow('five_hour', t('account.window.fiveHour'), record.fiveHour.usedPercent, 300, record.fiveHour.resetsAt));
  if (record.sevenDay && running(record.sevenDay.resetsAt)) windows.push(usageWindow('seven_day', t('account.window.sevenDay'), record.sevenDay.usedPercent, 10080, record.sevenDay.resetsAt));
  return stampWindows(windows, record.at, METHOD);
}

/** The usage source for Claude accounts, reading records in `dir`. */
export function claudeStatuslineSource(dir: string, identity = readClaudeIdentity): UsageSource {
  return {
    provider: 'claude',
    method: METHOD,
    async instead(account, previous, now) {
      const record = await readRecord(dir, account.home);
      const probed = await probedAt(dir, account.home);
      if (!record || !probed || now.getTime() - Date.parse(record.at) > FRESH_MS || now.getTime() - probed.getTime() > PROBE_AT_LEAST_EVERY_MS) return null;
      const own = recordWindows(record, now);
      if (own.length === 0) return null;
      // The windows the status line doesn't have (the per-model weeks only
      // `/usage` has, a five hours it left out) carried with their own time;
      // a report marks one that has reset. Where the two disagree, `/usage`
      // is asked again.
      const { windows, mismatches } = mergeWindows(previous ? accountWindows(previous) : [], own, now, METHOD);
      if (mismatches.length > 0) {
        reportMismatches(account.id, account.provider, mismatches);
        return null;
      }
      const status: AccountStatus = {
        ...baseStatus(account, now),
        state: 'ok',
        method: METHOD,
        identity: await identity(account),
        windows,
        credits: previous?.credits ?? null,
        fetchedAt: record.at,
      };
      return status;
    },
    async probed(account, _status, now) {
      await markProbed(dir, account.home, now);
    },
    async newer(home, since, now) {
      const record = await readRecord(dir, home);
      if (!record || !(Date.parse(record.at) > Date.parse(since))) return null;
      const windows = recordWindows(record, now);
      return windows.length > 0 ? { at: record.at, windows } : null;
    },
  };
}

/** Adds the status line to Claude Code's launches and the source to account-status; main.ts calls it once. */
export function registerUsageStatusline(dir = USAGE_STATUSLINE_DIR): () => void {
  const removeSettings = addLaunchSettings('claude-code', () => claudeStatuslineSettings(dir));
  const removeSource = addUsageSource(claudeStatuslineSource(dir));
  return () => { removeSettings(); removeSource(); };
}
