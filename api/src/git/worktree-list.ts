import { git } from './run.js';
import { keptAnswers } from './kept-answers.js';
import { gitDirsOf, worktreesStamp } from './stamps.js';

// A repo's worktrees as git lists them: read by the sidebar, the session
// files, the git view, the sweeps and landing.ts (which branch the main
// checkout has out), so kept in one place per repo while its worktree
// files are the same (stamps.ts worktreesStamp).

/** A worktree as `git worktree list --porcelain` tells it. */
export type WorktreeEntry = {
  path: string;
  head: string | null;
  // Short name; null when detached (or bare).
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  // git's own word that its folder is gone.
  prunable: boolean;
};

/** `git worktree list --porcelain -z`: one NUL per field, one more after each worktree. Pure. */
export function parseWorktreeList(out: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let entry: WorktreeEntry | null = null;
  for (const field of out.split('\0')) {
    if (!field) {
      if (entry) entries.push(entry);
      entry = null;
      continue;
    }
    const space = field.indexOf(' ');
    const key = space < 0 ? field : field.slice(0, space);
    const value = space < 0 ? '' : field.slice(space + 1);
    if (key === 'worktree') {
      if (entry) entries.push(entry);
      entry = { path: value, head: null, branch: null, detached: false, bare: false, locked: false, prunable: false };
    } else if (entry) {
      if (key === 'HEAD') entry.head = value || null;
      else if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '') || null;
      else if (key === 'detached') entry.detached = true;
      else if (key === 'bare') entry.bare = true;
      else if (key === 'locked') entry.locked = true;
      else if (key === 'prunable') entry.prunable = true;
    }
  }
  if (entry) entries.push(entry);
  return entries;
}

const worktreeLists = keptAnswers<string>();

/**
 * Every worktree of the repo `cwd` is in, its main checkout first. The
 * same list from any of them: kept per repo while its worktree files are
 * the same (stamps.ts worktreesStamp), as the sidebar, the session files,
 * the git view and the sweeps each ask for it.
 */
export async function listWorktrees(cwd: string): Promise<WorktreeEntry[]> {
  const dirs = await gitDirsOf(cwd);
  return parseWorktreeList(await worktreeLists.stamped(dirs?.commonDir ?? '', dirs && await worktreesStamp(dirs), () =>
    git(cwd, ['worktree', 'list', '--porcelain', '-z'])));
}

