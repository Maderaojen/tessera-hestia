import { copyFile, readdir, rm, stat, truncate } from 'node:fs/promises';
import path from 'node:path';
import type { UpkeepChore } from '../../contract/upkeep.js';
import { LEFT_BEHIND_MS, LOG_MAX_BYTES } from './budget.js';

// What the backend clears up after itself (docs/specs/host-upkeep.md step 4).
// Each chore says what it removed, for the journal; the host is reached only
// through these dependencies, so each is tested on its own.

export type OwnSession = { name: string; createdAt: number; command: string; socket: string };
export type ChoreDeps = {
  now(): number;
  /** The service's log file, or null where the system keeps it (journald). */
  logFile(): string | null;
  uploadsDir: string;
  /** Every session the registry has, trashed ones included. */
  sessions(): Promise<{ id: string; tmuxName: string }[]>;
  /** This install's own tmux sessions (its prefix and an id), on its own server. */
  ownTmux(): Promise<OwnSession[]>;
  isShell(command: string): boolean;
  /** Ends one, on the server it was listed on. */
  killTmux(name: string, socket: string): Promise<void>;
};

export type ChoreResult = { chore: UpkeepChore; removed: string[] };

/** Over LOG_MAX_BYTES: kept as `<log>.1` (one old file), the log started again. launchd appends, so it goes on writing at the new end. */
export async function rotateLog(deps: ChoreDeps): Promise<ChoreResult> {
  const file = deps.logFile();
  const size = file ? await stat(file).then((st) => st.size, () => 0) : 0;
  if (!file || size <= LOG_MAX_BYTES) return { chore: 'log', removed: [] };
  await copyFile(file, `${file}.1`);
  await truncate(file, 0);
  return { chore: 'log', removed: [`${path.basename(file)} (${Math.round(size / 1024 / 1024)} MB → ${path.basename(file)}.1)`] };
}

const SESSION_FOLDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A session's uploads once the session is gone for good (purged), a day after they were last touched. Notes' images stay. */
export async function sweepUploads(deps: ChoreDeps): Promise<ChoreResult> {
  const folders = await readdir(deps.uploadsDir, { withFileTypes: true }).catch(() => []);
  if (!folders.length) return { chore: 'uploads', removed: [] };
  const known = new Set((await deps.sessions()).map((session) => session.id));
  const removed: string[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !SESSION_FOLDER.test(folder.name) || known.has(folder.name)) continue;
    const full = path.join(deps.uploadsDir, folder.name);
    const touched = await stat(full).then((st) => st.mtimeMs, () => Number.NaN);
    if (!(deps.now() - touched >= LEFT_BEHIND_MS)) continue;
    await rm(full, { recursive: true, force: true });
    removed.push(folder.name);
  }
  return { chore: 'uploads', removed };
}

/**
 * A tmux session of this install's that no record names, left at a shell
 * (its CLI gone), a day old, ended on the server it was found on. One
 * running a CLI is never touched; nor one on another server (ownTmux lists
 * only this install's own), which another backend may own.
 */
export async function sweepStrayTmux(deps: ChoreDeps): Promise<ChoreResult> {
  const own = await deps.ownTmux();
  if (!own.length) return { chore: 'tmux', removed: [] };
  const recorded = new Set((await deps.sessions()).map((session) => session.tmuxName));
  const removed: string[] = [];
  for (const session of own) {
    if (recorded.has(session.name) || !deps.isShell(session.command) || deps.now() - session.createdAt < LEFT_BEHIND_MS) continue;
    await deps.killTmux(session.name, session.socket);
    removed.push(session.name);
  }
  return { chore: 'tmux', removed };
}

export const CHORES = [rotateLog, sweepUploads, sweepStrayTmux] as const;

/** Every chore in turn; one failing is noted and never stops the others. */
export async function runChores(deps: ChoreDeps, log: (message: string, error: unknown) => void = console.error): Promise<ChoreResult[]> {
  const results: ChoreResult[] = [];
  for (const chore of CHORES) {
    try {
      results.push(await chore(deps));
    } catch (error) {
      log(`[upkeep] ${chore.name} failed`, error);
    }
  }
  return results;
}

/** Whether the backend should restart itself: its memory over the line for this many samples in a row. */
export function overMemoryFor(samplesRssMb: readonly number[], limitMb: number, inARow: number): boolean {
  if (samplesRssMb.length < inARow) return false;
  return samplesRssMb.slice(-inARow).every((rss) => rss > limitMb);
}
