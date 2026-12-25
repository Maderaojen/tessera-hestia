import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import { FOLDER_FREQUENT_MAX, FOLDER_PINS_MAX, type FolderMarks, type FolderShortcut, type FolderShortcuts } from '../contract/fs.js';
import { STATE_DIR } from '../config.js';
import { listSessions } from '../registry/index.js';
import { protectedFolders } from '../host-platform/protected-folders.js';
import { folderMarker } from './folder-marks.js';

// The places to get to in one step (contract/fs.ts FolderShortcuts,
// capability folder_shortcuts; docs/specs/folders.md「常用的地方」): the
// folders pinned on this host, kept in STATE_DIR/folder-pins.json (each
// state dir its own: dev and stable never share them), and the folders
// sessions ran in most, by frecency over the host's session records — the
// same for every device, nothing kept of its own.
// - Frecency (zoxide's weights): each session counts by how lately it was
//   used — within an hour 4, a day 2, a week 0.5, else 0.25 — summed per
//   folder (its realpath: a symlink to it is the same folder); ties by the
//   latest. Shown by the path the latest session there started in, with
//   when that was (`lastAt`).
// - Gone folders aren't listed among the frequent; a pin stays, `missing`
//   (a disk not mounted comes back). A folder the system guards isn't
//   looked at from outside (a stat there can ask someone at the machine):
//   taken as there.

export type ShortcutSession = { cwd: string; lastAt: string };
export type PinsFile = { version: 1; pins: string[] };

export type FolderShortcutsDeps = {
  sessions(): Promise<readonly ShortcutSession[]>;
  pins: JsonFileStore<PinsFile>;
  /** Whether `target` is a folder now; null when it can't be told without asking (a guarded folder). */
  isFolder(target: string): Promise<boolean | null>;
  realpath(target: string): Promise<string | null>;
  /** A listing's marks for these folders (files/folder-marks.ts), by path. */
  marks(folders: readonly string[]): Promise<Map<string, FolderMarks>>;
  now(): number;
};

const HOUR = 3_600_000;

/** How much one use `age` ms ago counts (zoxide's weights). */
export function frecencyWeight(age: number): number {
  if (age < HOUR) return 4;
  if (age < 24 * HOUR) return 2;
  if (age < 7 * 24 * HOUR) return 0.5;
  return 0.25;
}

/** A path as written to compare: absolute, no trailing slash (`/` stays). */
export function cleanFolderPath(value: string): string {
  const resolved = path.resolve(value);
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved;
}

/** A pin's path as asked: absolute, not too long, no NUL; null otherwise. */
export function pinPathOf(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 || value.includes('\0')) return null;
  return cleanFolderPath(value);
}

/** The pins with `pin` put before `before` (one of them), else last; moved when it is pinned already. */
export function withPin(pins: readonly string[], pin: string, before: string | null): string[] {
  const rest = pins.filter((entry) => entry !== pin);
  const at = before ? rest.indexOf(before) : -1;
  return at < 0 ? [...rest, pin] : [...rest.slice(0, at), pin, ...rest.slice(at)];
}

function decodePins(raw: unknown): PinsFile {
  const list = typeof raw === 'object' && raw !== null ? (raw as { pins?: unknown }).pins : undefined;
  const pins: string[] = [];
  if (Array.isArray(list)) for (const entry of list) { const pin = pinPathOf(entry); if (pin && !pins.includes(pin)) pins.push(pin); }
  return { version: 1, pins: pins.slice(0, FOLDER_PINS_MAX) };
}

export function folderPinsStore(file: string): JsonFileStore<PinsFile> {
  return jsonFileStore({ path: file, empty: () => ({ version: 1, pins: [] }), decode: decodePins });
}

/** A pin past FOLDER_PINS_MAX. */
export class PinsFull extends Error {
  constructor() { super(`at most ${FOLDER_PINS_MAX} folders can be pinned`); }
}
/** The folder to pin isn't one. */
export class NotAFolder extends Error {
  constructor(target: string) { super(`not a folder: ${target}`); }
}

const nameOf = (folder: string) => path.basename(folder) || folder;

export type FolderShortcutsService = {
  shortcuts(): Promise<FolderShortcuts>;
  pin(target: string, before: string | null): Promise<FolderShortcuts>;
  unpin(target: string): Promise<FolderShortcuts>;
  /**
   * A folder moved or renamed (relocation/, ADR 0102): the pins in it put
   * where `map` says (one already pinned there kept once), in its write
   * turn. How many pins change; `write` false only counts. The frequent
   * folders follow by themselves: they are the sessions' cwds.
   */
  relocate(map: (p: string) => string | null, write: boolean): Promise<number>;
};

export function createFolderShortcuts(deps: FolderShortcutsDeps): FolderShortcutsService {
  // The folders by frecency, the latest path each was used by; a folder by its realpath.
  async function frequent(exclude: ReadonlySet<string>): Promise<{ path: string; latest: number }[]> {
    const now = deps.now();
    const sessions = await deps.sessions().catch(() => [] as ShortcutSession[]);
    const byFolder = new Map<string, { score: number; latest: number; path: string }>();
    const real = new Map<string, Promise<string | null>>();
    const located = await Promise.all(sessions.filter((session) => session.cwd?.startsWith('/')).map(async (session) => {
      const cwd = cleanFolderPath(session.cwd);
      if (!real.has(cwd)) real.set(cwd, deps.realpath(cwd));
      return { cwd, key: (await real.get(cwd)!) ?? cwd, at: Date.parse(session.lastAt) || 0 };
    }));
    for (const { cwd, key, at } of located) {
      const found = byFolder.get(key) ?? { score: 0, latest: -Infinity, path: cwd };
      found.score += frecencyWeight(Math.max(0, now - at));
      if (at > found.latest) { found.latest = at; found.path = cwd; }
      byFolder.set(key, found);
    }
    const ranked = [...byFolder.entries()]
      .filter(([key, found]) => !exclude.has(key) && !exclude.has(found.path))
      .sort((a, b) => b[1].score - a[1].score || b[1].latest - a[1].latest);
    const kept: { path: string; latest: number }[] = [];
    // Looked at in order, a few at a time, until enough are there.
    for (let at = 0; at < ranked.length && kept.length < FOLDER_FREQUENT_MAX; at += FOLDER_FREQUENT_MAX) {
      const batch = ranked.slice(at, at + FOLDER_FREQUENT_MAX);
      const there = await Promise.all(batch.map(([, found]) => deps.isFolder(found.path).catch(() => false)));
      batch.forEach(([, found], index) => { if (there[index] !== false && kept.length < FOLDER_FREQUENT_MAX) kept.push({ path: found.path, latest: found.latest }); });
    }
    return kept;
  }

  async function shortcuts(): Promise<FolderShortcuts> {
    const { pins } = await deps.pins.load();
    const pinnedReal = await Promise.all(pins.map(async (pin) => (await deps.realpath(pin)) ?? pin));
    const [often, there] = await Promise.all([
      frequent(new Set([...pins, ...pinnedReal])),
      Promise.all(pins.map((pin) => deps.isFolder(pin).catch(() => false))),
    ]);
    const marks = await deps.marks([...pins, ...often.map((found) => found.path)]).catch(() => new Map<string, FolderMarks>());
    const shortcut = (folder: string, missing = false, latest?: number): FolderShortcut => {
      const found = marks.get(folder);
      const lastAt = latest !== undefined && latest > 0 ? new Date(latest).toISOString() : null;
      return { path: folder, name: nameOf(folder), ...(found ? { marks: found } : {}), ...(missing ? { missing: true as const } : {}), ...(lastAt ? { lastAt } : {}) };
    };
    return { pins: pins.map((pin, index) => shortcut(pin, there[index] === false)), frequent: often.map((found) => shortcut(found.path, false, found.latest)) };
  }

  // One write at a time: two devices pinning at once both land.
  let writing: Promise<unknown> = Promise.resolve();
  function change(edit: (pins: readonly string[]) => Promise<string[]> | string[]): Promise<FolderShortcuts> {
    const run = writing.then(async () => {
      const file = await deps.pins.load();
      const next = await edit(file.pins);
      if (next.length !== file.pins.length || next.some((pin, index) => pin !== file.pins[index])) await deps.pins.save({ version: 1, pins: next });
    });
    writing = run.catch(() => {});
    return run.then(shortcuts);
  }

  return {
    shortcuts,
    pin: (target, before) => change(async (pins) => {
      const next = withPin(pins, target, before);
      if (next.length > FOLDER_PINS_MAX) throw new PinsFull();
      if (!pins.includes(target) && (await deps.isFolder(target).catch(() => false)) === false) throw new NotAFolder(target);
      return next;
    }),
    unpin: (target) => change((pins) => pins.filter((pin) => pin !== target)),
    async relocate(map, write) {
      let count = 0;
      const moved = (pins: readonly string[]) => {
        count = 0;
        const next: string[] = [];
        for (const pin of pins) {
          const to = map(pin);
          if (to !== null) count += 1;
          if (!next.includes(to ?? pin)) next.push(to ?? pin);
        }
        return next;
      };
      if (!write) moved((await deps.pins.load()).pins);
      else await change(moved);
      return count;
    },
  };
}

async function isFolderOnDisk(target: string): Promise<boolean | null> {
  if (protectedFolders().folderOf(target)) return null;
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

let shared: FolderShortcutsService | null = null;

/** This host's: the registry's sessions, the pins' file, the disk. */
export function folderShortcuts(): FolderShortcutsService {
  if (shared) return shared;
  shared = createFolderShortcuts({
    sessions: async () => (await listSessions()).map((session) => ({ cwd: session.cwd, lastAt: session.lastUserMessageAt ?? session.createdAt })),
    pins: folderPinsStore(path.join(STATE_DIR, 'folder-pins.json')),
    isFolder: isFolderOnDisk,
    realpath: (target) => realpath(target).catch(() => null),
    marks: (folders) => folderMarker().marks('/', folders),
    now: Date.now,
  });
  return shared;
}
