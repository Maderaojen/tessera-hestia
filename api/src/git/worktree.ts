import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { contains, defaultBranch, equivalentIn, fetchDefault } from './landing.js';
import { git, GitError } from './run.js';
import { keptAnswers } from './kept-answers.js';
import { BRANCH_REF, branchOfHead, fileStamps, gitDirsOf, refFiles } from './stamps.js';
import { listWorktrees } from './worktree-list.js';

// The few git writes the app makes, all for a delegation's worktree: a new worktree on a new
// branch, reading whether its work is committed, and — once the delegation
// is over, at the user's word — removing a clean worktree and deleting a
// merged branch; and, for a ticket's new worktree, one fetch of origin's
// default branch to start it from (freshBase). Nothing here pushes or
// merges, no checkout is changed by the fetch, and a branch is deleted only
// once it is checked to be merged (here, or into origin's default as last
// fetched). One commit is made: what an ended ticket's worktree had left
// uncommitted, on its own branch, before it is removed (commitLeftovers).

// A checkout of a large repo can take longer than a read.
const WORKTREE_ADD_TIMEOUT_MS = 120_000;

const headsAt = keptAnswers<string>();
const checkouts = keptAnswers<string>();

/** Where `dir`'s checkout is: its top folder, and its own and the shared git dir. */
export type CheckoutDirs = { root: string; gitDir: string; commonDir: string };

/**
 * The checkout `dir` is in; null when git names none. Throws GitError when
 * git can't answer (not a repo, timed out, missing). Where it is only
 * changes with the `.git` it is found from: kept while that is the same one
 * (stamps.ts).
 */
export async function checkoutOf(dir: string): Promise<CheckoutDirs | null> {
  const found = await gitDirsOf(dir);
  const located = await checkouts.stamped(dir, found && `${found.dotGit}:${found.dotGitIno}`, () =>
    git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']));
  const [root, gitDir, commonDir] = located.split('\n').map((line) => line.trim());
  return root && gitDir && commonDir ? { root, gitDir, commonDir } : null;
}

/** The files HEAD is read from: HEAD itself and, on a branch, the branch's ref files; null when they can't be told. */
async function headStamp(cwd: string): Promise<{ key: string; stamp: string } | null> {
  const dirs = await gitDirsOf(cwd);
  if (!dirs) return null;
  const head = path.join(dirs.gitDir, 'HEAD');
  const ref = await branchOfHead(head);
  return { key: dirs.gitDir, stamp: await fileStamps([head, ...(ref ? refFiles(dirs, ref) : [])]) };
}

/** The commit HEAD is at, or null in a repo with no commit yet. */
export async function headCommit(cwd: string): Promise<string | null> {
  try {
    const stamped = await headStamp(cwd);
    return (await headsAt.stamped(stamped?.key ?? '', stamped?.stamp ?? null, async () => (await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).trim())) || null;
  } catch (error) {
    if (error instanceof GitError && error.kind === 'failed') return null;
    throw error;
  }
}

// A fetch that hangs (offline, a remote that never answers) is given up on
// quickly: the worktree then starts from the local branch.
export const BASE_FETCH_TIMEOUT_MS = 15_000;

/**
 * Where a new worktree of the repo starts (ADR 0090): origin's default
 * branch, fetched now, when origin answers (`remote`) — a repo beside the
 * app (the shared libs) has no deploy keeping its local main fresh;
 * else the local default branch: `local` when the repo has no origin to
 * fetch, `offline` when the fetch failed. Only `refs/remotes/origin/<branch>`
 * is updated; no checkout or local branch is touched. Null when the repo
 * has no default branch with a commit (the caller keeps its own base).
 */
export async function freshBase(repoRoot: string, timeoutMs = BASE_FETCH_TIMEOUT_MS): Promise<{ commit: string; from: 'remote' | 'local' | 'offline' } | null> {
  const branch = await defaultBranch(repoRoot);
  if (!branch) return null;
  const tip = async (ref: string) => (await git(repoRoot, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { okExitCodes: [1, 128] })).trim() || null;
  const hasOrigin = (await git(repoRoot, ['remote'])).split('\n').some((name) => name.trim() === 'origin');
  if (hasOrigin) {
    const fetched = await fetchDefault(repoRoot, timeoutMs);
    const remote = fetched ? await tip(`refs/remotes/origin/${branch}`) : null;
    if (remote) return { commit: remote, from: 'remote' };
  }
  const local = await tip(`refs/heads/${branch}`);
  return local ? { commit: local, from: hasOrigin ? 'offline' : 'local' } : null;
}

const branchesOut = keptAnswers<string>();

/** The branch checked out in `cwd`; null when detached. */
export async function currentBranch(cwd: string): Promise<string | null> {
  // Read for every session every few seconds: kept while the checkout's HEAD file is the same (stamps.ts).
  const dirs = await gitDirsOf(cwd);
  const name = await branchesOut.stamped(dirs?.gitDir ?? '', dirs && await fileStamps([path.join(dirs.gitDir, 'HEAD')]), async () =>
    (await git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { okExitCodes: [1] })).trim());
  return name || null;
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  const out = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { okExitCodes: [1] });
  return out.trim().length > 0;
}

/**
 * Everything uncommitted in the worktree at `cwd` — staged, unstaged and
 * untracked (not ignored) files — committed on its branch as one plain
 * commit (2026-12-13, 工單 Q-T1230: an ended ticket's worktree is removed,
 * and nothing in it may be lost). As the repo's configured user; no hooks
 * run (`--no-verify`: it only keeps what was there, it goes nowhere) and
 * nothing is signed (no prompt can hang a sweep). Its commit; throws when
 * git refuses (no user configured, a conflict left in the index).
 */
export async function commitLeftovers(cwd: string, message: string): Promise<string> {
  await git(cwd, ['add', '--all']);
  await git(cwd, ['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', message]);
  return (await git(cwd, ['rev-parse', 'HEAD'])).trim();
}

/** Nothing uncommitted: no staged, unstaged or untracked (not ignored) file. */
export async function isClean(cwd: string): Promise<boolean> {
  return (await git(cwd, ['status', '--porcelain', '--untracked-files=normal'])).trim() === '';
}

/**
 * A worktree at `dir` with `branch` checked out, from `base` when the
 * branch doesn't exist yet. Run in the repo (`repoRoot`).
 */
export async function addWorktree(repoRoot: string, dir: string, branch: string, base: string | null): Promise<void> {
  const args = await branchExists(repoRoot, branch)
    ? ['worktree', 'add', '--end-of-options', dir, branch]
    : ['worktree', 'add', '-b', branch, '--end-of-options', dir, ...(base ? [base] : [])];
  await git(repoRoot, args, { timeoutMs: WORKTREE_ADD_TIMEOUT_MS });
}

/**
 * Whether `branch` is merged: into the repo's HEAD (what `git branch -d`
 * asks), or its tip into the default branch here or on origin as last
 * fetched (landing.ts) — a pull request merged on GitHub in a repo whose
 * main checkout nobody pulls (ADR 0090) — or every change of it is in
 * that default branch under other ids (landing.ts equivalentIn). Asked only before deleting a
 * branch. Whether work has landed is landing.ts landedIn.
 */
export async function isMerged(repoRoot: string, branch: string): Promise<boolean> {
  const merged = await git(repoRoot, ['branch', '--list', '--merged', 'HEAD', '--format=%(refname:short)', '--end-of-options', branch]);
  if (merged.split('\n').some((line) => line.trim() === branch)) return true;
  const base = await defaultBranch(repoRoot);
  if (!base) return false;
  const refs = [`refs/heads/${base}`, `refs/remotes/origin/${base}`];
  for (const ref of refs) {
    if (await contains(repoRoot, ref, `refs/heads/${branch}`)) return true;
  }
  // Every change of it in main under other ids (cherry-picked, squashed, rebased after merging; Q-T1153).
  for (const ref of refs) {
    if (await equivalentIn(repoRoot, ref, `refs/heads/${branch}`)) return true;
  }
  return false;
}

// What git writes in a branch's reflog when a commit is made on it (commit,
// its amend/merge/cherry-pick forms, cherry-pick, revert, am, a merge that
// made a merge commit) — not when it is only moved to commits made
// elsewhere (created, rebased, pulled, fast-forwarded, reset, renamed).
const MADE_HERE = /^(commit( \([^)]*\))?|cherry-pick|revert|am|merge [^:]*: Merge made)\b/;

/**
 * Whether a commit was ever made on `branch`, as its reflog tells; null
 * when that can't be told (no reflog: core.logAllRefUpdates off; no such
 * branch). A branch moved onto main without a commit of its own (`git
 * rebase origin/main` in a worktree just opened) points at a commit main
 * has, as a merged one does: only this tells them apart (2026-12-07,
 * Q-T954).
 */
const reflogs = keptAnswers<string>();

export async function madeCommits(repoRoot: string, branch: string): Promise<boolean | null> {
  // Asked of every open ticket's worktree on each sweep: kept while the
  // branch's reflog file (appended to on every move) and ref are the same.
  const ref = `refs/heads/${branch}`;
  const dirs = BRANCH_REF.test(ref) ? await gitDirsOf(repoRoot) : null;
  const out = await reflogs.stamped(`${dirs?.commonDir ?? ''}\0${ref}`, dirs && await fileStamps([path.join(dirs.commonDir, 'logs', ref), ...refFiles(dirs, ref)]), () =>
    git(repoRoot, ['log', '-g', '--format=%gs', '--end-of-options', ref], { okExitCodes: [128] }));
  const lines = out.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  return lines.some((line) => MADE_HERE.test(line));
}

/**
 * Removes a worktree whole or not at all. `git worktree remove` deletes file
 * by file, and with a node_modules inside it outlasts git's time limit and
 * is killed halfway, leaving a worktree that looks full of deleted files and
 * is never clean again (2026-11-15). So the folder is moved aside first (a
 * rename, which can't stop halfway), git forgets it (`prune`), and the
 * moved-aside folder is deleted last: if that deletion fails or is slow,
 * only a folder git no longer knows is left. Callers check it is clean.
 *
 * The moved-aside folder when its deletion failed (logged with the fixed
 * code worktree_aside_left), else null. No retry here: the caller hands it
 * to tessera-fleet's sweep (`heavy-run sweep --worktree`, its ADR 0031),
 * the one owner of what is left behind (ADR 0120).
 */
export async function removeWorktree(repoRoot: string, dir: string): Promise<string | null> {
  const aside = `${dir}.removing-${Date.now()}`;
  await rename(dir, aside);
  try {
    await pruneWorktrees(repoRoot);
  } catch (error) {
    await rename(aside, dir).catch(() => undefined);
    throw error;
  }
  return rm(aside, { recursive: true, force: true }).then(() => null, (error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[git] worktree_aside_left: ${aside} could not be deleted (${reason}); heavy-run sweep takes it`);
    return aside;
  });
}

/** Forgets worktrees whose folder is gone. */
export async function pruneWorktrees(repoRoot: string): Promise<void> {
  await git(repoRoot, ['worktree', 'prune']);
}

export { listWorktrees, parseWorktreeList, type WorktreeEntry } from './worktree-list.js';

/** How many entries `git status` has: staged, unstaged and untracked (not ignored). */
export async function changedCount(cwd: string): Promise<number> {
  // One line each (a rename too; a name with a newline comes quoted).
  return (await git(cwd, ['status', '--porcelain', '--untracked-files=normal'])).split('\n').filter((line) => line.trim() !== '').length;
}

/**
 * Deletes a merged branch (isMerged: into HEAD, or into the default branch
 * here or on origin as last fetched — a repo whose main nobody pulls, ADR
 * 0090), never one with work only it has. Not `git branch -d`: with an
 * upstream it asks the upstream instead, and refused a branch merged into
 * main whose remote branch still had a closed pull request's commits
 * (2026-11-20); nor does it know a main merged on GitHub and only fetched.
 * So: merged, checked out in no worktree, then deleted only if it still
 * points where it was checked (`update-ref -d <ref> <old>`), and its
 * upstream settings with it.
 */
export async function deleteMergedBranch(repoRoot: string, branch: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const tip = (await git(repoRoot, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).trim();
  if (!(await isMerged(repoRoot, branch))) throw new Error(`${branch} is not merged; it is kept`);
  if ((await listWorktrees(repoRoot)).some((entry) => entry.branch === branch)) throw new Error(`${branch} is checked out in a worktree`);
  await git(repoRoot, ['update-ref', '-d', ref, tip]);
  await git(repoRoot, ['config', '--remove-section', `branch.${branch}`]).catch(() => undefined);
}
