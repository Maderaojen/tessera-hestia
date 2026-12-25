// A project's files and git, read-only.
// Every call names one of the project's registered paths as `root`; every
// path in a request or response is relative to that root, POSIX-style.
// Needs the `repo_view` capability (meta.ts).

import type { Provider, RuntimeId } from './runtimes.js';

/** Where HEAD is, and how it stands against its upstream. */
export type RepoBranchState = {
  // The branch name; null when detached or before the first commit.
  head: string | null;
  // HEAD's sha; null before the first commit.
  oid: string | null;
  detached: boolean;
  // A branch with no commit yet.
  unborn: boolean;
  // e.g. 'origin/main'; null when the branch tracks nothing.
  upstream: string | null;
  // Counted against the upstream as of the last fetch; null without one.
  ahead: number | null;
  behind: number | null;
};

/** One of the project's paths, as git sees it: GET /projects/:id/repos. */
export type RepoRoot = {
  path: string;
  primary: boolean;
  // false when the folder is gone from this host.
  exists: boolean;
  // null when the path isn't inside a git work tree.
  repo: null | {
    toplevel: string;
    // Where the root sits in the repo: '' at its top, else 'sub/dir/'.
    prefix: string;
    branch: RepoBranchState;
    // Uncommitted entries under the root, untracked ones included; null on
    // another worktree of a path's repo, not counted here (ADR 0061: its
    // status is read once it is the one shown).
    changedCount: number | null;
    // When the repo last fetched (FETCH_HEAD's time); null if never.
    lastFetchAt: string | null;
  };
  // Why git couldn't read it, when it couldn't (repo is null then):
  // dubious_ownership = the repo belongs to another user.
  repoError: null | 'timeout' | 'dubious_ownership' | 'error';
  // Set on a delegation's or a branch line's worktree, listed after the
  // project's own paths while it exists; it isn't one of them.
  spawn?: { kind: 'delegation' | 'fork'; id: string; title: string; branch: string | null } | null;
  // Set on another worktree of the repo a project path is in, at the same
  // subfolder (ADR 0061), listed last: its branch as `git worktree list`
  // has it. Its repo.branch has no upstream counts and repo.lastFetchAt is null.
  worktree?: { branch: string | null } | null;
};

export type RepoRootsResponse = { roots: RepoRoot[] };

/** What a worktree is for, when Hestia made it: a delegation's or a branch line's. */
export type RepoWorktreeSpawn = {
  kind: 'delegation' | 'fork';
  id: string;
  title: string;
  // A delegation's DelegationStatus, a branch line's ForkStatus.
  status: string;
  // A delegation accepted, rejected or stopped; a branch line closed or
  // given up starting.
  ended: boolean;
  // What cleaning it up now would be refused for; null when it would go
  // through. Only read once it has ended. A delegation's worktree goes
  // with an unmerged branch (the branch stays); a branch line's only with
  // a merged one.
  cleanupBlocked: null | 'workspace_dirty' | 'branch_not_merged';
  // Its own session.
  sessionId: string | null;
};

/**
 * One worktree of the repo a root is in.
 * Only what it is, never what is in it: a worktree that isn't one of the
 * roots the git view reads is listed, not opened (`root` null).
 */
export type RepoWorktree = {
  // Its top folder, as git gives it.
  path: string;
  // The repo's main checkout (listed first).
  main: boolean;
  // Holds the root it was asked about.
  current: boolean;
  // Short name; null when detached.
  branch: string | null;
  head: string | null;
  detached: boolean;
  locked: boolean;
  // false when its folder is gone (git says it can be pruned).
  exists: boolean;
  // Uncommitted entries, untracked ones included; null when unknown.
  changedCount: number | null;
  // Its branch's work landed (git/landing.ts: the main checkout's branch, or
  // the default branch here or on origin); null for the main checkout, a
  // detached one, or unknown.
  merged: boolean | null;
  // The root the git view opens it as; null when it doesn't read it.
  root: string | null;
  spawn: RepoWorktreeSpawn | null;
};

/**
 * GET /projects/:id/repo/worktrees?root= — `endedKept`: Hestia's own that
 * are over but still there; at `endedKeptWarnAt` or more, the user is
 * told to clean up.
 */
export type RepoWorktreesResponse = { worktrees: RepoWorktree[]; endedKept: number; endedKeptWarnAt: number };

export type RepoChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflicted';

/** One uncommitted entry. */
export type RepoFileChange = {
  // Relative to the root; an untracked folder ends with '/'.
  path: string;
  // A rename or copy's source.
  origPath: string | null;
  // The index against HEAD (staged).
  staged: RepoChangeKind | null;
  // The work tree against the index; untracked and conflicted go here.
  unstaged: RepoChangeKind | null;
  submodule: boolean;
  // How many lines each side adds and removes (`git diff --numstat`): the
  // staged side against HEAD, the unstaged one against the index (an
  // untracked file's lines, counted). null on a side with no change; inside
  // it, null for a binary file. Absent from a backend without
  // `repo_status_numstat`, and when the status left them out (statsOmitted).
  stagedStat?: RepoLineStat | null;
  unstagedStat?: RepoLineStat | null;
};

/** Lines added and removed; null for a binary file. */
export type RepoLineStat = { additions: number | null; deletions: number | null };

export type RepoCommitSummary = {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authoredAt: string; // ISO
  subject: string;
};

/** GET /projects/:id/repo/status?root= */
export type RepoStatus = {
  root: string;
  prefix: string;
  branch: RepoBranchState;
  lastFetchAt: string | null;
  // At most 2000; filesTruncated says there were more.
  files: RepoFileChange[];
  filesTruncated: boolean;
  // What "not pushed" is counted against: the branch's upstream; with none,
  // every remote; 'none' when the repo has no remote at all.
  unpushedBase: 'upstream' | 'remotes' | 'none';
  // Newest first, at most 100.
  unpushed: RepoCommitSummary[];
  unpushedTruncated: boolean;
  // Changes whenever a local branch or HEAD moves.
  refsFingerprint: string;
  // The files' line counts were left out (too many changes, or git
  // couldn't say in time); the rest of the status is whole.
  statsOmitted?: boolean;
};

/**
 * What a diff compares: worktree = HEAD against the work tree (everything
 * `commit -a` would take); staged = HEAD against the index; unstaged = the
 * index against the work tree; commit = a commit against its first parent;
 * range = one commit against another (`base`, `head`), from where they
 * met (`range=merge-base`, git's base...head) or directly (`direct`,
 * base..head) — capability repo_branch_lines.
 */
export type RepoDiffMode = 'worktree' | 'staged' | 'unstaged' | 'commit' | 'range';

/** How a range compares: from where the two met, or one tip against the other. */
export type RepoRangeKind = 'merge-base' | 'direct';

export type RepoDiffLine = {
  kind: 'context' | 'add' | 'del' | 'note';
  text: string;
  oldNo: number | null;
  newNo: number | null;
};

export type RepoDiffHunk = {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: RepoDiffLine[];
};

/** GET /projects/:id/repo/diff?root=&path=&orig=&mode=&commit= */
export type RepoDiff = {
  path: string;
  origPath: string | null;
  mode: RepoDiffMode;
  status: RepoChangeKind | null;
  binary: boolean;
  // Cut at 5000 lines or 512 KiB of patch.
  truncated: boolean;
  hunks: RepoDiffHunk[];
};

/** A file a commit changed. */
export type RepoCommitFile = {
  // Relative to the root; a file elsewhere in the repo starts with '../'
  // and has outsideRoot set (listed, but no diff).
  path: string;
  origPath: string | null;
  status: RepoChangeKind;
  // null for a binary file.
  additions: number | null;
  deletions: number | null;
  outsideRoot: boolean;
};

/** GET /projects/:id/repo/commit?root=&sha= */
export type RepoCommitDetail = RepoCommitSummary & {
  committerName: string;
  committedAt: string; // ISO
  // The whole message.
  message: string;
  // Against the first parent (a merge too), at most 1000.
  files: RepoCommitFile[];
  filesTruncated: boolean;
};

/** One entry of a folder in the file tree. */
export type RepoTreeEntry = {
  name: string;
  // Relative to the root.
  path: string;
  // submodule: a folder that is a repo of its own (has its own .git).
  type: 'dir' | 'file' | 'symlink' | 'submodule';
  // Bytes, for a file; null otherwise.
  size: number | null;
  // Matched by .gitignore and not tracked; always false outside a repo.
  ignored: boolean;
  // A symlink's target: inside the root, a dir or a file to open; 'outside'
  // leads out of the root and 'broken' to nothing — neither opens.
  linkTarget?: 'dir' | 'file' | 'broken' | 'outside';
  // Likely holds secrets (fs-guard isSensitivePath: .env, keys, credentials, a
  // .ssh or .aws folder…): listed, never opened — repo/file and repo/diff
  // answer path_sensitive. Absent when not.
  sensitive?: true;
};

/** GET /projects/:id/repo/tree?root=&dir=&ignored= */
export type RepoTreeListing = {
  root: string;
  // The folder listed, relative to the root ('' for the root itself).
  dir: string;
  // Whether the root is in a git work tree; the tree works either way.
  isRepo: boolean;
  // Folders first, then by name; at most 3000, truncated says there were more.
  entries: RepoTreeEntry[];
  truncated: boolean;
};

/** GET /projects/:id/repo/file?root=&path=&rev= */
export type RepoFileContent = {
  path: string;
  // The commit it was read from (rev=HEAD or a sha, e.g. for a deleted
  // file); null for the file as it is in the work tree.
  rev: string | null;
  size: number;
  // A NUL byte in its first 8000 bytes: not shown.
  binary: boolean;
  // Over 1 MiB: not sent.
  tooLarge: boolean;
  // null when binary or tooLarge.
  text: string | null;
};

/** A local branch, as the history marks it. */
export type RepoBranchRef = {
  name: string;
  tip: string;
  // Short, e.g. 'origin/main'; null when it tracks nothing.
  upstream: string | null;
  // Where the upstream is, as of the last fetch; null without one, or when
  // it's gone from the remote.
  upstreamTip: string | null;
  ahead: number | null;
  behind: number | null;
  // Tracks a branch the remote no longer has.
  upstreamGone: boolean;
};

/** The local branches and HEAD, for drawing the history. */
export type RepoRefs = {
  // branch null: detached (oid set) or no commit yet (oid null too).
  head: { branch: string | null; oid: string | null };
  // Always the leftmost lane; null when none can be told (no main/master…).
  defaultBranch: string | null;
  branches: RepoBranchRef[];
  // Commits a local branch (or a detached HEAD) has that no remote does,
  // at most 1000.
  unpushed: string[];
  unpushedBase: 'remotes' | 'none';
  // Changes whenever a local branch or HEAD moves.
  fingerprint: string;
  lastFetchAt: string | null;
};

/**
 * GET /projects/:id/repo/log?root=&cursor=&limit=&branches= — the local
 * branches' history (plus a detached HEAD's), newest first in topological
 * order, a page at a time (default 200, at most 500). `refs` comes with the
 * first page only; a cursor from before a branch moved answers 409
 * repo_changed. `branches` (comma-separated, capability repo_branch_lines)
 * walks only those local branches — names that aren't one are left out —
 * and `refs.branches` lists only them; a cursor is for the same branches.
 */
export type RepoLogPage = {
  commits: RepoCommitSummary[];
  nextCursor: string | null;
  refs: RepoRefs | null;
};

/**
 * GET /projects/:id/repo/file-history?root=&path=&cursor=&limit=
 * (capability repo_file_history): one file's commits from HEAD, newest
 * first, followed across renames, a page at a time (default 50, at most
 * 200). `path` is where the file was in that commit, relative to the root
 * (a rename's older name; null when it was outside the root), for its
 * change in that commit (/repo/diff mode=commit). A cursor from before
 * HEAD moved starts again from the top (`restarted`).
 */
export type RepoFileHistoryPage = {
  commits: (RepoCommitSummary & { path: string | null })[];
  nextCursor: string | null;
  restarted: boolean;
};

/** One file a quick open can offer: relative to the root. */
export type RepoListedFile = {
  path: string;
  // Likely holds secrets (as RepoTreeEntry's): offered, never opened.
  sensitive?: true;
};

/**
 * GET /projects/:id/repo/files?root= (capability repo_file_list): every
 * file under the root that git tracks or would (untracked, not ignored),
 * for finding one by name. A root outside a git work tree lists nothing
 * (isRepo false): its folders are the tree's to walk.
 */
export type RepoFileList = {
  isRepo: boolean;
  // By path; at most 20000, truncated says there were more.
  files: RepoListedFile[];
  truncated: boolean;
};

/** A file a conversation changed, under one of its project's roots. */
export type RepoTouchedFile = {
  root: string;
  // Relative to the root.
  path: string;
  // The last change's time, when known (from the transcript); null from git.
  lastAt: string | null;
  // How many edits touched it (transcript); 1 from git.
  count: number;
};

/**
 * GET /projects/:id/repo/touched?session= (capability
 * conversation_touched_files): the files a conversation of the project
 * changed, and how that is known.
 * - git: the session is a delegation's or branch line's working in a
 *   worktree of its own — what its branch changed since it was cut, plus
 *   what isn't committed there: complete.
 * - transcript: the edit tools in the CLI's transcripts (Claude Code,
 *   Codex) that succeeded — a file changed any other way (a shell command,
 *   a formatter, git itself) isn't seen. `missing`: some transcript is gone
 *   (cleaned up by its CLI), so earlier edits may be left out.
 * - unsupported: no transcript Hestia can read (Agy).
 * Files outside the project's roots, or that it never opens (sensitive,
 * denied), are left out.
 */
export type RepoTouchedFiles = {
  source: 'git' | 'transcript' | 'unsupported';
  files: RepoTouchedFile[];
  missing: boolean;
  truncated: boolean;
};

/**
 * A delegation's or branch line's branch in this repo, as the history's
 * overview shows it (GET /projects/:id/repo/branch-lines, capability
 * repo_branch_lines). Read off Hestia's own records: a commit made in the
 * main worktree is nobody's line, and nothing is guessed from its time.
 */
export type RepoBranchLine = {
  kind: 'delegation' | 'fork';
  id: string;
  // The delegation's or branch line's title (its conversation's name).
  title: string;
  // A delegation's DelegationStatus, a branch line's ForkStatus.
  status: string;
  // Accepted, rejected, stopped; closed, given up starting.
  ended: boolean;
  // Its own session, and the one it was started from.
  sessionId: string | null;
  originSessionId: string | null;
  // Which CLI works on it (its own session's); null when not known yet.
  provider: Provider | null;
  runtimeId: RuntimeId | null;
  branch: string | null;
  // The branch's commit; null once the branch is gone (deleted after its
  // work was merged, or by hand) — then nothing more about it is known.
  tip: string | null;
  // Where its own work starts: where it met the default branch, or, once
  // merged, the commit it was cut from. null when neither can be told.
  base: string | null;
  // Its own commits (base..tip) and what they changed (base...tip).
  ahead: number | null;
  filesChanged: number | null;
  additions: number | null;
  deletions: number | null;
  // Its tip is in the default branch; null without one.
  merged: boolean | null;
  // Its worktree while there is one: `root` is the project root that
  // opens it (null when the git view doesn't read it), `cleanupBlocked`
  // as RepoWorktreeSpawn's, read once it has ended.
  worktree: null | {
    path: string;
    exists: boolean;
    root: string | null;
    changedCount: number | null;
    cleanupBlocked: null | 'workspace_dirty' | 'branch_not_merged';
  };
};

/** GET /projects/:id/repo/branch-lines?root= — the lines still going first; at most 50. */
export type RepoBranchLinesResponse = {
  defaultBranch: string | null;
  lines: RepoBranchLine[];
  truncated: boolean;
};

/**
 * GET /projects/:id/repo/compare?root=&base=&head=&range= (capability
 * repo_branch_lines): the files that differ between two commits, from
 * where they met (`merge-base`: what `head` changed since) or tip against
 * tip (`direct`). Only commit shas, each checked to be one.
 */
export type RepoCompare = {
  base: string;
  head: string;
  range: RepoRangeKind;
  // Where the two met; null when they never did (or range is direct).
  mergeBase: string | null;
  files: RepoCommitFile[];
  truncated: boolean;
};

/**
 * One scope of changes: two commits compared tip against tip. Its files
 * and each file's diff come from GET /repo/compare and GET /repo/diff
 * (mode=range) with these `base` and `head` and range=direct. Both may be
 * a snapshot the host made of the work tree (untracked files that aren't
 * ignored included), which isn't on any branch.
 */
export type RepoChangeScope = {
  base: string;
  head: string;
  // How many files differ, and their lines (null: a binary file among them).
  files: number;
  additions: number | null;
  deletions: number | null;
};

/**
 * One turn of the AI: the checkout as it was when the turn started (a
 * snapshot the host took then) against when the next turn started, or the
 * work tree now for the latest turn. Edits in the checkout in between
 * count, whoever made them (another conversation, an editor), and so do
 * commits written there; what HEAD took in from elsewhere (a `git pull`,
 * the host's auto deploy, a reset or rebase onto fetched commits) doesn't:
 * `base` is then the start with those laid on it (turn-changes/outside.ts).
 * The conversation's scope is counted the same way.
 */
export type RepoTurnScope = RepoChangeScope & {
  // 1, 2, … in the order the host saw this conversation's turns start.
  turn: number;
  // When the host took the snapshot (the turn's start).
  at: string;
  // When the message that opened the turn was sent, when known: for
  // matching the turn to its message in the transcript.
  messageAt: string | null;
};

/**
 * GET /projects/:id/repo/change-scopes?root=&session=&conversation=
 * (capability repo_change_scopes): what one conversation's checkout has
 * changed, by scope. `conversation` defaults to the session's active one.
 * Turns come from snapshots the host takes as each turn starts (kept
 * under refs/hestia/turns/, the oldest pruned): a turn started before the
 * host took them, or in another checkout than `root`'s, isn't listed. A
 * folder that isn't a git work tree answers not_a_git_repo. Uncommitted
 * changes stay GET /repo/status.
 */
export type RepoChangeScopes = {
  root: string;
  conversationId: string;
  // The work tree now, as a commit (HEAD itself when nothing is changed):
  // the `head` of every scope that ends now.
  now: string;
  // Oldest first; only the latest ones when there are many (turnsTruncated).
  turns: RepoTurnScope[];
  turnsTruncated: boolean;
  // The whole conversation: its first listed turn's start against now;
  // null with no turn snapshot yet.
  conversation: (RepoChangeScope & { sinceTurn: number; since: string }) | null;
  // The branch checked out against the default branch where they met
  // (`against` names it, from origin as last fetched when it has it): what
  // a pull request of it merges, commits only. null on the default branch
  // itself, a detached HEAD, or with no default branch.
  branch: (RepoChangeScope & { name: string; against: string; againstRef: string }) | null;
};
