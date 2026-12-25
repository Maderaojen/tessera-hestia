import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { FULL_COMMIT_SHA } from '../contract/commits.js';

// What a folder is to git, read from git's own files and never by running
// git (docs/plans/project-roots.md B3): whether it is a work tree's top
// (its `.git`), the branch its HEAD names, the top of the work tree it is
// inside, and how many of its subfolders are work trees. The one reading of
// `.git` for the listing's marks (folder-marks.ts) and the facts a project
// write is checked on (projects/folderFacts.ts); the disk is handed in so a
// test needs no repo.

export type GitDisk = {
  /** What `<folder>/.git` is: 'dir', 'file' or null (none, unreadable). */
  gitEntry(folder: string): Promise<'dir' | 'file' | null>;
  /** A `.git` file's text (its `gitdir:` line). */
  readGitFile(folder: string): Promise<string>;
  /** `<gitDir>/HEAD`'s text; '' when it can't be read. */
  readHead(gitDir: string): Promise<string>;
  /** The folder's subfolders (not symlinks), or null when it can't be read or holds more than `max` entries. */
  subfolders(folder: string, max: number): Promise<string[] | null>;
};

/** More entries than this in a folder: how many repos it holds isn't counted (not given rather than slow). */
export const CHILD_REPOS_MAX_ENTRIES = 500;

/** The git dir a `.git` file names (`gitdir: <path>`, relative to `folder`); null when it names none. */
export function gitDirOfFile(text: string, folder: string): string | null {
  const line = text.split('\n').find((entry) => entry.startsWith('gitdir:'));
  return line ? path.resolve(folder, line.slice('gitdir:'.length).trim()) : null;
}

/** The main checkout a worktree's `.git` file names (`gitdir: <repo>/.git/worktrees/<name>`); null for a submodule's or anything else. */
export function worktreeOfGitFile(text: string, folder: string): string | null {
  const gitdir = gitDirOfFile(text, folder);
  const match = gitdir ? /^(.*)\/\.git\/worktrees\/[^/]+\/?$/.exec(gitdir) : null;
  return match?.[1] || null;
}

/** The branch a HEAD names (`ref: refs/heads/<branch>`); a detached HEAD's commit, its first 7; null for anything else. */
export function branchOfHead(text: string): string | null {
  const head = text.trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  if (ref) return ref[1]!;
  return FULL_COMMIT_SHA.test(head) ? head.slice(0, 7).toLowerCase() : null;
}

/** The branch of the work tree whose top `folder` is (its `.git` of `kind`); null when not known. */
export async function branchOf(disk: GitDisk, folder: string, kind: 'dir' | 'file'): Promise<string | null> {
  const gitDir = kind === 'dir' ? path.join(folder, '.git') : gitDirOfFile(await disk.readGitFile(folder).catch(() => ''), folder);
  return gitDir ? branchOfHead(await disk.readHead(gitDir).catch(() => '')) : null;
}

/**
 * The top of the work tree `folder` is in: the closest folder from it up
 * that has a `.git` (itself when it has one); null when none has. `skip`:
 * a folder not to look at (a guarded one) — then null, not a guess.
 */
export async function repoTopOf(disk: GitDisk, folder: string, skip: (folder: string) => boolean = () => false): Promise<string | null> {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (skip(at)) return null;
    if (await disk.gitEntry(at).catch(() => null)) return at;
    if (at === path.dirname(at)) return null;
  }
}

/** How many of `folder`'s subfolders are work trees (have a `.git`); null when that can't be told (unreadable, too many entries). */
export async function childRepoCount(disk: GitDisk, folder: string, skip: (folder: string) => boolean = () => false): Promise<number | null> {
  const subfolders = await disk.subfolders(folder, CHILD_REPOS_MAX_ENTRIES).catch(() => null);
  if (!subfolders) return null;
  const kinds = await Promise.all(subfolders.filter((sub) => !skip(sub)).map((sub) => disk.gitEntry(sub).catch(() => null)));
  return kinds.filter(Boolean).length;
}

/** This host's disk. */
export const gitDiskOnDisk: GitDisk = {
  async gitEntry(folder) {
    try {
      const found = await stat(path.join(folder, '.git'));
      return found.isDirectory() ? 'dir' : found.isFile() ? 'file' : null;
    } catch {
      return null;
    }
  },
  readGitFile: (folder) => readFile(path.join(folder, '.git'), 'utf8').then((text) => text.slice(0, 4096)),
  readHead: (gitDir) => readFile(path.join(gitDir, 'HEAD'), 'utf8').then((text) => text.slice(0, 1024), () => ''),
  async subfolders(folder, max) {
    try {
      const entries = await readdir(folder, { withFileTypes: true });
      if (entries.length > max) return null;
      return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(folder, entry.name));
    } catch {
      return null;
    }
  },
};
