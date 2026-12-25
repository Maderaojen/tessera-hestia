import { spawn } from 'node:child_process';
import os from 'node:os';
import { childEnv } from '../programs/child-env.js';
import { failReading, failRun, ReadingTimeout } from './problem.js';
import { baseStatus, usageWindow, type AccountRef, type AccountStatus, type UsageWindow } from './types.js';
import { t } from '../i18n/index.js';

// Agy's own quota, as its `/usage` slash command reads it from Google, run
// in print mode with JSON output (Agy 1.5.3, 2026-11-13):
//   agy -p /usage --output-format json --print-timeout 30s
// prints one JSON object whose `command.data.groups[].buckets[]` carry
// `id`, `window` ('5h' | 'weekly'), `remaining_fraction` (0–1) and
// `reset_time` (ISO). It starts no conversation (no new database under
// conversations/) and works in a folder Agy doesn't trust. Signed out, it
// prints "Authentication required" with a sign-in link and waits 60 s for
// a code, so the probe stops it there.
// Captures: test/account-status/fixtures/agy-usage*.
export const AGY_USAGE_ARGS = ['-p', '/usage', '--output-format', 'json', '--print-timeout', '30s'];
const TIMEOUT_MS = 45_000;
const SIGNED_OUT = /Authentication required/;

// The Gemini group is what Agy runs on unless another model is picked, so
// its windows are the account's five_hour / seven_day (what a handoff
// weighs, limits.ts LIMIT_WINDOWS); other groups are kept as extras.
const MAIN_GROUP = /^Gemini Models$/i;

export type AgyUsageRun = { stdout: string; code: number | null; signedOut: boolean };

/** Runs Agy's `/usage` in print mode; stops it at once if it asks for a sign-in. */
export function runAgyUsage(argv: string[], env: Record<string, string>, unsetEnv: string[] = [], timeoutMs = TIMEOUT_MS): Promise<AgyUsageRun> {
  return new Promise((resolve, reject) => {
    const spawnEnv: NodeJS.ProcessEnv = { ...childEnv(), ...env };
    for (const key of unsetEnv) delete spawnEnv[key];
    // A neutral folder: nothing of a project's is read, and no project's
    // trust is asked for.
    const child = spawn(argv[0]!, argv.slice(1), { cwd: os.tmpdir(), env: spawnEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let settled = false;
    const finish = (result: AgyUsageRun | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already gone */ }
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new ReadingTimeout('agy /usage timed out')), timeoutMs);
    const watch = (chunk: string) => {
      if (SIGNED_OUT.test(chunk)) finish({ stdout, code: null, signedOut: true });
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; watch(stdout); });
    child.stderr.on('data', watch);
    child.on('error', (error) => finish(error));
    child.on('close', (code) => finish({ stdout, code, signedOut: SIGNED_OUT.test(stdout) }));
  });
}

type RawBucket = { id?: unknown; name?: unknown; window?: unknown; remaining_fraction?: unknown; reset_time?: unknown };
type RawGroup = { name?: unknown; buckets?: unknown };
type RawResult = { status?: unknown; error?: unknown; command?: { name?: unknown; data?: { groups?: unknown } } };

/** The last line of stdout that is a JSON object (print mode may log above it). */
function lastJson(stdout: string): RawResult | null {
  const lines = stdout.trim().split('\n').reverse();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try { return JSON.parse(trimmed) as RawResult; } catch { /* not this one */ }
  }
  try { return JSON.parse(stdout) as RawResult; } catch { return null; }
}

const WINDOW_MINUTES: Record<string, number> = { '5h': 300, weekly: 10080 };

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function mapBucket(group: string, bucket: RawBucket): UsageWindow | null {
  if (typeof bucket.remaining_fraction !== 'number' || !Number.isFinite(bucket.remaining_fraction)) return null;
  const window = typeof bucket.window === 'string' ? bucket.window : '';
  const minutes = WINDOW_MINUTES[window] ?? null;
  const main = MAIN_GROUP.test(group);
  let id: string;
  let label: string;
  if (window === '5h') {
    id = main ? 'five_hour' : `five_hour_${slug(group)}`;
    label = main ? t('account.window.fiveHour') : t('account.window.fiveHourOf', { qualifier: group });
  } else if (window === 'weekly') {
    id = main ? 'seven_day' : `seven_day_${slug(group)}`;
    label = main ? t('account.window.sevenDay') : t('account.window.sevenDayOf', { qualifier: group });
  } else {
    id = `agy_${slug(typeof bucket.id === 'string' ? bucket.id : group)}`;
    label = typeof bucket.name === 'string' ? bucket.name : group;
  }
  const used = Math.round((1 - bucket.remaining_fraction) * 1000) / 10;
  const resetsAt = typeof bucket.reset_time === 'string' && !Number.isNaN(Date.parse(bucket.reset_time))
    ? new Date(bucket.reset_time).toISOString() : null;
  return usageWindow(id, label, used, minutes, resetsAt);
}

/** Agy's `/usage` print-mode output as an account status. */
export function mapAgyUsage(account: AccountRef, run: AgyUsageRun, now: Date = new Date()): AccountStatus {
  const status: AccountStatus = { ...baseStatus(account, now), method: 'agy-cli-usage' };
  if (run.signedOut) {
    return failReading(status, 'signed_out', t('account.probe.agySignedOut'));
  }
  const result = lastJson(run.stdout);
  if (!result) return failReading(status, 'unreadable', t('account.probe.agyUnreadable'));
  if (result.status !== 'SUCCESS') {
    return typeof result.error === 'string' && result.error
      ? failReading(status, 'no_answer', result.error)
      : failReading(status, 'unreadable', t('account.probe.agyUnreadable'));
  }
  const groups = Array.isArray(result.command?.data?.groups) ? (result.command!.data!.groups as RawGroup[]) : [];
  const windows: UsageWindow[] = [];
  for (const group of groups) {
    const name = typeof group.name === 'string' ? group.name : '';
    if (!Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets as RawBucket[]) {
      const mapped = mapBucket(name, bucket);
      if (mapped && !windows.some((w) => w.id === mapped.id)) windows.push(mapped);
    }
  }
  if (windows.length === 0) return failReading(status, 'unreadable', t('account.probe.agyUnreadable'));
  // The account's own windows first, as Claude's and Codex's are.
  const order = (id: string) => (id === 'five_hour' ? 0 : id === 'seven_day' ? 1 : 2);
  status.windows = windows.sort((a, b) => order(a.id) - order(b.id));
  status.state = 'ok';
  return status;
}

export async function probeAgy(account: AccountRef, now: () => Date = () => new Date()): Promise<AccountStatus> {
  try {
    const run = await runAgyUsage([...account.launch, ...AGY_USAGE_ARGS], account.env, account.unsetEnv);
    return mapAgyUsage(account, run, now());
  } catch (error) {
    return failRun({ ...baseStatus(account, now()), method: 'agy-cli-usage' }, error);
  }
}
