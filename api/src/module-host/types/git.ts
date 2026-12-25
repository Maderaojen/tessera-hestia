import type { RepoBranchState, RepoCommitSummary, RepoFileChange } from '../../contract/repo.js';
import type { SessionWorktree } from '../../contract/sessionWorktree.js';

// Git, and the worktrees made for tickets.
// Part of the module host's types: modules reach it through ../types.ts.

/** What a folder's repository has not committed or not pushed yet. */
export type ModuleWorkingState = { branch: RepoBranchState; files: RepoFileChange[]; unpushed: RepoCommitSummary[] };

/** A merged pull request, from the default branch's merge commit (ModuleHost.git.mergedPullRequests). */
export type ModuleMergedPullRequest = { number: number; branch: string; title: string | null; commit: string; mergedAt: string };

/**
 * A ticket's own worktree (ADR 0078 §2): the repo it was cut from, the
 * folder to work in (the project folder's own subfolder inside it), the
 * worktree's top folder, its branch and the commit it started from.
 * Version 4 (2026-11-15).
 */
export type ModuleWorktree = { repoRoot: string; path: string; worktree: string; branch: string; baseCommit: string | null };

/** Where a new worktree started: origin's default branch fetched now, the local one (no origin), or the local one because the fetch failed. */
export type ModuleWorktreeBase = 'remote' | 'local' | 'offline';

/** A worktree a module made for a session (contract/sessionWorktree.ts, the core's OwnedWorktree too). */
export type ModuleSessionWorktree = SessionWorktree;

/** Git, as the app runs it (git/run.ts). Version 4. */
export type ModuleGitPort = {
  /**
   * The files git would list under `folder` (tracked, and untracked ones
   * not ignored), relative to it; null when it isn't in a work tree.
   * Throws when git fails otherwise.
   */
  listFiles(folder: string): Promise<string[] | null>;
  /**
   * `folder`'s branch, its files not committed (those under `folder`) and
   * its commits not pushed (none when that can't be told); null when it
   * isn't in a work tree or git can't say. Never fails. Optional: a module
   * reads its absence as can't say.
   */
  workingState?(folder: string): Promise<ModuleWorkingState | null>;
  /**
   * The repository's remotes under `folder`, each by its name and its
   * address as git would fetch it (`git remote get-url`: insteadOf
   * applied); null when it isn't in a work tree. Version 4 (2026-11-13,
   * only added; optional as projects.folders is).
   */
  remotes?(folder: string): Promise<{ name: string; url: string }[] | null>;
  /**
   * The files `commits` changed (each against its first parent; a root
   * commit against nothing), paths from the repository's root, each once;
   * a commit git doesn't know is left out. Null when `folder` isn't in a
   * work tree. Version 4 (2026-11-15, only added; optional as remotes
   * is), for the ledger's rules written.
   */
  changedFiles?(folder: string, commits: readonly string[]): Promise<string[] | null>;
  /**
   * The subjects of `commits` (their messages' first lines), by id; a
   * commit git doesn't know is left out; null when `folder` isn't in a
   * work tree. Version 4 (2026-11-20, only added; optional), for the
   * ledger's record of what was done on a ticket (ADR 0093 §4).
   */
  commitSubjects?(folder: string, commits: readonly string[]): Promise<{ sha: string; subject: string }[] | null>;
  /**
   * The commits on `branch` since it left `base` (null: since it left the
   * default branch) committed at `since` (ISO time) or later, by the
   * committer's time, full ids, oldest first; null when that can't be
   * told. Version 4 (2026-11-21, only added; optional), for the ledger's
   * cross-check of a 做了 (commits made on a ticket's branch while a
   * session had it).
   */
  commitsSince?(folder: string, branch: string, since: string, base: string | null): Promise<string[] | null>;
  /**
   * A commit in `folder`'s repo, by its id or a short one: its full id and
   * when it was committed (ISO, the committer's time); null when the repo
   * hasn't it. Version 4 (2026-12-13, only added; optional), for the
   * ledger's cross-check of a 做了's commits in a repo its ticket had a
   * worktree in, that worktree removed or the commit rebased (Q-T475).
   */
  commitIn?(folder: string, sha: string): Promise<{ sha: string; at: string } | null>;
  /**
   * The default branch of `folder`'s repo (git/landing.ts); null when none
   * can be told. Version 4 (2026-12-25, only added; optional), for the
   * ledger's record of a run on it (core/tapsVerify.ts).
   */
  defaultBranch?(folder: string): Promise<string | null>;
  /**
   * The pull requests merged after `from` (null: the newest few) up to
   * `to` (a commit or a ref), from the default branch's merge commits
   * (src/git/merges.ts), oldest first; null when that can't be told.
   * Version 4 (2026-11-23, only added; optional), for the dev deploy
   * timeline.
   */
  mergedPullRequests?(folder: string, from: string | null, to: string): Promise<ModuleMergedPullRequest[] | null>;
  /**
   * The commits a merge commit brought (`<merge>^1..<merge>^2`), newest
   * first, at most `max`, with how many more (src/git/merges.ts); null
   * when that can't be told. Version 4 (2026-11-23, only added;
   * optional), for the dev deploy timeline's pull requests sent from
   * outside the ledger.
   */
  mergeCommits?(folder: string, merge: string, max: number): Promise<{ commits: { sha: string; subject: string }[]; more: number } | null>;
  /**
   * Where a commit has landed (src/git/landing.ts, the one 「合併了沒」):
   * `landedIn` the branch that has it, or null; `contains` whether `ref`
   * has `commit`; `branchFiles` what it changes since it left the default
   * branch. Version 4 (2026-11-19, only added; optional), for the ledger's
   * tickets on their way to dev (ADR 0088).
   */
  landing?: {
    landedIn(folder: string, commit: string): Promise<string | null>;
    contains(folder: string, ref: string, commit: string): Promise<boolean>;
    /** Whether `ref` has `commit`'s change, under its id or others (landing.ts hasChange, landedIn's rule) (2026-12-14, only added; optional). */
    has?(folder: string, ref: string, commit: string): Promise<boolean>;
    branchFiles(folder: string, commit: string): Promise<string[] | null>;
    /** The commits `commit` has since it left the default branch, oldest first, with their subjects (2026-11-20, only added; optional; ADR 0093 §4). */
    branchCommits?(folder: string, commit: string): Promise<{ sha: string; subject: string }[] | null>;
  };
};

/**
 * A ticket's own worktree, made and removed as a delegation's is
 * (spawn/workspace.ts: the folder beside the repo, `<repo>-ticket-<id>`).
 * Version 4 (2026-11-15, only added; optional as projects.folders is:
 * without it a module opens none).
 */
export type ModuleWorktreesPort = {
  /**
   * Makes it on a new `branch` from origin's default branch, fetched now
   * (`base` 'remote'), else the local default branch ('local': no origin;
   * 'offline': the fetch failed), else `folder`'s HEAD (no `base`); one
   * already there on that branch is taken as it is, nothing fetched (no
   * `base`). Null when `folder` is in no git repo with a commit. Throws
   * when git fails.
   */
  open(folder: string, input: { id: string; branch: string }): Promise<(ModuleWorktree & { base?: ModuleWorktreeBase }) | null>;
  /**
   * Whether its folder is still there, has nothing uncommitted, its
   * work (more than where it started, with a commit made on its branch)
   * is in the repo's checked-out or default branch, and (`fresh`) it has
   * nothing of its own: still at the commit it started from, or only
   * moved onto commits the default branch has (rebased onto origin's
   * main before its first commit; 2026-12-07, before which that counted
   * as merged).
   */
  state(worktree: ModuleWorktree): Promise<{ exists: boolean; clean: boolean; merged: boolean; fresh: boolean }>;
  /**
   * Removes it (only with nothing uncommitted) and, with `deleteBranch`,
   * its branch (only a merged one); nothing is done when either is refused.
   */
  remove(worktree: ModuleWorktree, options: { deleteBranch: boolean }): Promise<{ ok: true; branchDeleted: boolean } | { ok: false; code: 'workspace_dirty' | 'branch_not_merged' }>;
  /**
   * Pushes its branch to the repo's `origin` under the same name (git/landing.ts
   * pushBranch), so its work is kept there too. `no_remote`: the repo has
   * no origin; `failed`: git refused (offline, rejected). 2026-12-12,
   * only added, optional (ADR 0107: before a worktree is parked).
   */
  push?(worktree: ModuleWorktree): Promise<{ ok: true } | { ok: false; code: 'no_remote' | 'failed'; message: string }>;
  /**
   * Commits everything uncommitted in it on its own branch (git/worktree.ts
   * commitLeftovers: the repo's user, no hooks), so removing it loses
   * nothing: its commit, or why git refused. 2026-12-13, only added,
   * optional (工單 Q-T1230: an ended ticket's worktree is removed).
   */
  commitLeft?(worktree: ModuleWorktree, message: string): Promise<{ ok: true; commit: string } | { ok: false; message: string }>;
};
