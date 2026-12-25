import path from 'node:path';
import { isSensitivePath } from '@maderaojen/fs-guard';
import type { RepoFileList } from '../contract/repo.js';
import { GitError, git } from './run.js';

// Listing a root's files for finding one by name (quick open), and what a
// branch changed for "the files this conversation touched" — both from git,
// both relative to the root (git's own `-- .` and --relative keep them to
// it).

export const MAX_LISTED_FILES = 20_000;

/**
 * The root's tracked files and untracked ones not ignored, by path. `offered`
 * says which to list at all (the caller's fence: never the backend's own
 * state or the user's keys, should they sit under the root).
 */
export async function readFileList(rootReal: string, offered: (absolute: string) => boolean): Promise<RepoFileList> {
  let out: string;
  try {
    out = await git(rootReal, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', '.']);
  } catch (error) {
    if (error instanceof GitError && error.kind === 'not_repo') return { isRepo: false, files: [], truncated: false };
    throw error;
  }
  const paths = [...new Set(out.split('\0').filter(Boolean))].sort();
  const allowed = paths.filter((relative) => offered(path.join(rootReal, relative)));
  return {
    isRepo: true,
    files: allowed.slice(0, MAX_LISTED_FILES).map((relative) => (isSensitivePath(relative) ? { path: relative, sensitive: true as const } : { path: relative })),
    truncated: allowed.length > MAX_LISTED_FILES,
  };
}

/**
 * What the work tree at `cwd` has changed since `base`: the commits made
 * since (`base...HEAD`, its merge base with HEAD, so a base moved on
 * doesn't count), and what isn't committed yet, untracked files included.
 * Relative to `cwd`; a deleted file is listed too.
 */
export async function readChangesSince(cwd: string, base: string): Promise<string[]> {
  const [committed, uncommitted, untracked] = await Promise.all([
    git(cwd, ['diff', '--name-only', '--relative', '-z', '--no-renames', `${base}...HEAD`, '--', '.']),
    git(cwd, ['diff', '--name-only', '--relative', '-z', '--no-renames', 'HEAD', '--', '.']),
    git(cwd, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.']),
  ]);
  return [...new Set([committed, uncommitted, untracked].flatMap((out) => out.split('\0').filter(Boolean)))].sort();
}
