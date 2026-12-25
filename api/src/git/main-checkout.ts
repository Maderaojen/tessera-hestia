import path from 'node:path';
import { git } from './run.js';
import { gitDirsOf } from './stamps.js';

// Which folder to run something about a commit in, when it was made in a
// worktree that may be gone by now (ADR 0107: a ticket's worktree parked
// while its preview waits for the person): the repo's main checkout —
// the folder its worktrees share their .git with — never the worktree.
// The commit and the repo's own files (.fleet/config.json) are there all
// the same. Read-only.

/**
 * Where the repo `cwd` is in keeps what its worktrees share (its common
 * .git): the same folder for every worktree of one repo. From git's own
 * files (stamps.ts), as git finds it; git itself only for a repo those
 * can't tell (reftable). Null: not in a repo, or gone.
 */
export async function commonDirOf(cwd: string): Promise<string | null> {
  const dirs = await gitDirsOf(cwd);
  if (dirs) return dirs.commonDir;
  try {
    return (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim() || null;
  } catch {
    return null;
  }
}

/** The main checkout of the repo `folder` is in (its common .git's folder); null: not in a repo, or gone. */
export async function mainCheckoutOf(folder: string): Promise<string | null> {
  const common = await commonDirOf(folder);
  if (!common) return null;
  // A bare repo has no checkout: its own folder.
  return path.basename(common) === '.git' ? path.dirname(common) : common;
}

/** Whether the repo at `folder` has `commit`. */
export async function hasCommit(folder: string, commit: string): Promise<boolean> {
  try {
    await git(folder, ['cat-file', '-e', '--end-of-options', `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The main checkout to run in for `commit` made in `folder`: that folder's
 * repo's while it is there; else (gone) the first of `candidates` (the
 * projects' folders) whose repo has the commit; null: none has it.
 */
export async function mainCheckoutFor(folder: string, commit: string, candidates: () => Promise<readonly string[]>): Promise<string | null> {
  const own = await mainCheckoutOf(folder);
  if (own) return own;
  const seen = new Set<string>();
  for (const candidate of await candidates()) {
    const checkout = await mainCheckoutOf(candidate);
    if (!checkout || seen.has(checkout)) continue;
    seen.add(checkout);
    if (await hasCommit(checkout, commit)) return checkout;
  }
  return null;
}
