import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

// Where a program is: the one lookup of a name on a PATH in the backend
// (findProgram), and its remembered form for programs run many times a
// second (commandPath). Spawning a bare name makes the system try every
// PATH folder in turn until one has it: with this host's long PATH that
// was ~10 failed spawns for every tmux call, ~4,000 a minute on quasar
// (fs_usage, 2026-12-09). The child's environment, PATH included, is
// unchanged; only the program's own path is given in full. If it
// disappears (an upgrade moved it), the run fails with ENOENT and the
// caller forgets it (forgetCommandPath), so the next run looks it up again.
// Running one is run-program.ts.

/** The places `name` would be on `searchPath`, in order: one per absolute folder (a relative one is skipped: it depends on the cwd). */
export function pathCandidates(name: string, searchPath: string | undefined): string[] {
  return (searchPath ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, name));
}

/** Whether `file` is a file this process may run. */
export function isProgramFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

/**
 * `name`'s full path on `searchPath` (a PATH value), as found (not resolved:
 * a link to the current version stays the link), or null when no folder has
 * it. An absolute `name` is itself when it is a program; any other name with
 * a `/` is never looked up.
 */
export function findProgram(name: string, searchPath: string | undefined): string | null {
  if (path.isAbsolute(name)) return isProgramFile(name) ? name : null;
  if (!name || name.includes('/')) return null;
  return pathCandidates(name, searchPath).find(isProgramFile) ?? null;
}

const found = new Map<string, string>();

/** `name`'s full path on `searchPath` (the child's PATH), found once, or `name` itself when it has none or holds a `/`. */
export function commandPath(name: string, searchPath: string | undefined): string {
  if (name.includes('/')) return name;
  const key = `${name}\0${searchPath ?? ''}`;
  const known = found.get(key);
  if (known) return known;
  const program = findProgram(name, searchPath);
  if (!program) return name;
  found.set(key, program);
  return program;
}

/** Look `name` up again next time (its remembered path failed to run). */
export function forgetCommandPath(name: string): void {
  for (const key of found.keys()) if (key.startsWith(`${name}\0`)) found.delete(key);
}

/** Whether `error` says the program itself was not there to run. */
export function isMissingProgram(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
