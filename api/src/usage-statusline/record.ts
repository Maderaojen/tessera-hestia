import { writeFileAtomic } from '@maderaojen/json-file-store';
import { createHash } from 'node:crypto';
import { mkdir, open as openFile, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// What the status line process (claude-statusline.ts) keeps of Claude Code's
// status line input, one file per Claude account, and how it is read back.
// Claude Code's documented status line input carries `rate_limits` —
// `five_hour` and `seven_day`, each `used_percentage` (0–100) and
// `resets_at` (Unix seconds) — for a subscription account once the session
// has had a reply (verified with 2.1.330, 2026-11-22; none before the first
// reply; no per-model weekly window, which only `/usage` shows).
// Capture: test/fixtures/usage-statusline/statusline-2.1.330.json.
//
// The numbers are the ones the session saw in its last reply, not current
// ones: Claude Code runs the status line on other events too (a resume, a
// permission mode change, a window reaching its reset…), and an idle session
// keeps handing over the week it last saw (docs: a window is dropped only
// once its reset passes). quasar 2026-12-11: ~/.claude sessions idle since
// Dec 8–11 (2.1.337) wrote 45% and 87% for a week `/usage` put at 99%, over
// the working session's numbers. So a record is dated by the session's last
// reply in its transcript (only that timestamp is read), and an earlier one
// never replaces a later one.

export type StatuslineWindow = { usedPercent: number; resetsAt: string };
export type StatuslineRecord = {
  /** When the session got these numbers: its last reply (ISO). */
  at: string;
  /** The account's config folder the numbers belong to. */
  configDir: string;
  /** Claude Code's version that gave them. */
  version: string | null;
  fiveHour: StatuslineWindow | null;
  sevenDay: StatuslineWindow | null;
};

/** The account's config folder as Claude Code sees it: CLAUDE_CONFIG_DIR, else ~/.claude. */
export function configDirOf(env: NodeJS.ProcessEnv, home = os.homedir()): string {
  const set = env.CLAUDE_CONFIG_DIR?.trim();
  return path.resolve(set ? set : path.join(home, '.claude'));
}

/** The file one account's record is kept in: named by a hash of its config folder (no path in the name). */
export function recordFile(dir: string, configDir: string): string {
  return path.join(dir, `${createHash('sha256').update(path.resolve(configDir)).digest('hex').slice(0, 24)}.json`);
}

/** The file whose time says when the CLI's own `/usage` last answered for the account. */
export function probedFile(dir: string, configDir: string): string {
  return recordFile(dir, configDir).replace(/\.json$/, '.probed');
}

function windowOf(value: unknown): StatuslineWindow | null {
  if (!value || typeof value !== 'object') return null;
  const { used_percentage: used, resets_at: resets } = value as Record<string, unknown>;
  if (typeof used !== 'number' || !Number.isFinite(used) || typeof resets !== 'number' || !Number.isFinite(resets)) return null;
  return { usedPercent: Math.min(100, Math.max(0, used)), resetsAt: new Date(resets * 1000).toISOString() };
}

/** The record for one status line input, or null when it carries no rate limits. */
export function recordOf(input: unknown, configDir: string, at: Date): StatuslineRecord | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const limits = raw.rate_limits;
  if (!limits || typeof limits !== 'object') return null;
  const fiveHour = windowOf((limits as Record<string, unknown>).five_hour);
  const sevenDay = windowOf((limits as Record<string, unknown>).seven_day);
  if (!fiveHour && !sevenDay) return null;
  return { at: at.toISOString(), configDir: path.resolve(configDir), version: typeof raw.version === 'string' ? raw.version : null, fiveHour, sevenDay };
}

/** How much of a transcript's end is searched for the last reply. */
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/** The time of the last reply from the model in a transcript's lines (not Claude Code's own `<synthetic>` ones); null when none. */
export function lastReplyAtIn(text: string): Date | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"assistant"')) continue;
    try {
      const entry = JSON.parse(line) as { type?: unknown; timestamp?: unknown; message?: { model?: unknown } };
      if (entry.type !== 'assistant' || entry.message?.model === '<synthetic>' || typeof entry.timestamp !== 'string') continue;
      const at = new Date(entry.timestamp);
      if (!Number.isNaN(at.getTime())) return at;
    } catch {
      // a line cut at the tail's start, or half written
    }
  }
  return null;
}

/** When the session at `transcript` last had a reply (its end read only); null when it can't be told. */
export async function lastReplyAt(transcript: string | undefined | null): Promise<Date | null> {
  if (!transcript) return null;
  try {
    const handle = await openFile(transcript, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return lastReplyAtIn(buffer.toString('utf8'));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * Writes the record (a temporary file, then renamed: a reader never sees
 * half of it), unless the account's record has numbers from a later reply
 * (another, working session's).
 */
export async function writeRecord(dir: string, record: StatuslineRecord): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const kept = await readRecord(dir, record.configDir);
  if (kept && Date.parse(kept.at) > Date.parse(record.at)) return;
  const file = recordFile(dir, record.configDir);
  await writeFileAtomic(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/** One account's record, or null (none, unreadable, another account's). */
export async function readRecord(dir: string, configDir: string): Promise<StatuslineRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(recordFile(dir, configDir), 'utf8')) as StatuslineRecord;
    if (path.resolve(parsed.configDir) !== path.resolve(configDir) || Number.isNaN(Date.parse(parsed.at))) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Notes that the CLI's own `/usage` answered for the account now. */
export async function markProbed(dir: string, configDir: string, at: Date): Promise<void> {
  const file = probedFile(dir, configDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await utimes(file, at, at);
  } catch {
    await writeFile(file, '', { mode: 0o600 });
    await utimes(file, at, at);
  }
}

/** When the CLI's own `/usage` last answered for the account; null when never noted. */
export async function probedAt(dir: string, configDir: string): Promise<Date | null> {
  try {
    return (await stat(probedFile(dir, configDir))).mtime;
  } catch {
    return null;
  }
}
