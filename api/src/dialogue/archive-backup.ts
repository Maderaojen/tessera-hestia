// Backing up dialogue archives before startup work rewrites them
// (turn-number-migration.ts, backfillRevisedTurns in turns.ts), and putting
// one back when its rewrite fails.
//
// A backup is a folder STATE_DIR/backups/<label>-<time>/ with each archive
// under dialogue/, at its path below DIALOGUE_ROOT, and any other file
// (registry.json) at its top. The folder is made only when there is
// something to copy, and the caller rewrites nothing unless the whole
// backup is in place.
import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { DIALOGUE_ROOT, STATE_DIR } from '../config.js';

export const backupsRoot = () => path.join(STATE_DIR, 'backups');

/** The folder for a new backup: `<label>-<time>`, the time sortable and safe in a file name. */
export function backupDir(label: string, now: Date): string {
  return path.join(backupsRoot(), `${label}-${now.toISOString().replace(/[:.]/g, '-')}`);
}

/** Where `archive` is kept in `backup`. */
export function archiveCopy(backup: string, archive: string): string {
  return path.join(backup, 'dialogue', path.relative(DIALOGUE_ROOT, archive));
}

async function copyIfThere(from: string, to: string): Promise<boolean> {
  await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
  try {
    await copyFile(from, to);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Copies `archives` (and `others`, by their file name) into `backup`. One
 * that isn't there is skipped: restoreArchive leaves it as is. Throws when
 * any copy fails, so the caller rewrites nothing.
 */
export async function backUpArchives(backup: string, archives: readonly string[], others: readonly string[] = []): Promise<void> {
  for (const file of others) await copyIfThere(file, path.join(backup, path.basename(file)));
  for (const archive of archives) await copyIfThere(archive, archiveCopy(backup, archive));
}

/**
 * The archive back as it was in `backup`; one that wasn't there then is
 * left as is (the rewrites only add its lines). Answers whether it was put back.
 */
export async function restoreArchive(backup: string, archive: string): Promise<boolean> {
  const original = await readFile(archiveCopy(backup, archive)).catch(() => null);
  if (original === null) return false;
  await writeFileAtomic(archive, original, { mode: 0o600 });
  return true;
}

/**
 * Removes all but the newest `keep` backups made under `label` (their
 * names sort by time). Others' backups are left alone. Answers how many were removed.
 */
export async function pruneBackups(label: string, keep: number): Promise<number> {
  const names = await readdir(backupsRoot()).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [] as string[];
    throw err;
  });
  const pattern = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{4}-\\d{2}-\\d{2}T`);
  const old = names.filter((name) => pattern.test(name)).sort().slice(0, -keep || undefined);
  for (const name of old) await rm(path.join(backupsRoot(), name), { recursive: true, force: true });
  return old.length;
}
