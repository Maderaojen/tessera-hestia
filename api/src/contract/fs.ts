/** Filesystem browsing DTOs; only directories are selectable project paths. */

/**
 * What a folder is to someone writing code, on a listing's folder entries
 * (GET /fs, GET /host-files/list) of a backend listing filesystem_marks. Each key only when it holds; an
 * older backend sends none, and an app reads none as nothing to show.
 * - repo: a git work tree's top folder (a `.git` folder or file in it,
 *   one stat a folder, no git run); a worktree's (its `.git` a file
 *   naming the repo's worktrees) says the main checkout it belongs to.
 *   `branch` (2026-12-19, only added): the branch its HEAD names, or a
 *   detached HEAD's commit (its first 7), read from git's files.
 * - repoTop (2026-12-19, only added): the top of the work tree this folder
 *   is inside, for a folder that isn't a top itself (not under `repo`,
 *   which an app shows as a repo).
 * - childRepos (2026-12-19, only added): how many of its direct
 *   subfolders are work trees, for a folder in no repo that holds one or
 *   more; absent also when it wasn't counted in time.
 * - project: the Hestia project whose folder it is — one of its paths, or
 *   a worktree of its repos (files/project-roots.ts, ADR 0061).
 * - sessions: sessions started in this very folder (not in the trash):
 *   how many, and when the latest was last used.
 * repoTop and childRepos are facts for contract/folderCheck.ts checkFolder
 * (docs/plans/project-roots.md B3): read only there.
 */
export type FolderMarks = {
  repo?: { worktreeOf?: string; branch?: string };
  repoTop?: string;
  childRepos?: number;
  project?: { id: string };
  sessions?: { count: number; lastAt: string };
};

/**
 * `modifiedAt`: ISO time the folder last changed (a listing's, GET /fs, since
 * 2026-11-17: sorted by date in the picker); missing from an older host, a
 * search's results, or one the host couldn't look at — sorted by name then.
 */
export type DirEntry = { name: string; path: string; modifiedAt?: string; marks?: FolderMarks };
export type DirListing = { path: string; parent: string | null; entries: DirEntry[] };
export type DirSearchEntry = DirEntry & { relativePath: string };
// protected: folders the system guards (macOS: Documents, Desktop…) weren't
// searched, since reading one can wait for someone at the machine.
export type SearchIncompleteReason = 'timeout' | 'limit' | 'unreadable' | 'symlink' | 'protected';
/**
 * complete only proves uniqueness when the entire descendant scope was read.
 * With filesystem_search_ranked, entries come best first (meta.ts).
 */
export type DirSearch = { path: string; entries: DirSearchEntry[]; complete: boolean; incompleteReasons: SearchIncompleteReason[] };

/** One of a repo's worktrees, as the info column lists them. */
export type FolderInfoWorktree = { path: string; branch: string | null; current: boolean };

/**
 * GET /fs/info?path= (filesystem_marks): what the picker's last column says
 * about the one folder marked, read when asked (git runs here, never for a
 * listing). `repo` when the folder is in a git work tree: its branch (null
 * when detached), how many entries `git status` lists (null when that
 * couldn't be read), the main checkout when this is another worktree, and
 * every worktree of the repo (at most FOLDER_INFO_WORKTREES). `project` and
 * `sessions` as the listing's marks; `sessions.latest` is the one used last
 * there, by its id and the name the app shows.
 */
export type FolderInfo = {
  path: string;
  repo: { top: string; branch: string | null; changes: number | null; worktreeOf: string | null; worktrees: FolderInfoWorktree[] } | null;
  project: { id: string } | null;
  sessions: { count: number; lastAt: string; latest: { id: string; name: string } } | null;
};
export const FOLDER_INFO_WORKTREES = 20;

/**
 * The places to get to in one step (capability folder_shortcuts;
 * docs/specs/folders.md「常用的地方」): GET /fs/shortcuts.
 * - pins: the folders pinned on this host, in the order given (POST and
 *   DELETE /fs/pins), at most FOLDER_PINS_MAX; one not there now (a disk
 *   not mounted) stays, `missing`.
 * - frequent: where sessions ran (the host's session records, not those in
 *   the trash), by frecency — how often, weighted by how lately — the
 *   pinned ones and those gone left out, at most FOLDER_FREQUENT_MAX.
 * Each folder by its path and name, with a listing's marks (FolderMarks)
 * when the host can tell them in time. `lastAt` (2026-12-19, only added;
 * the frequent ones): when a session there was last used (the picker's
 * recent tiles say how long ago).
 */
export type FolderShortcut = { path: string; name: string; marks?: FolderMarks; missing?: true; lastAt?: string };
export type FolderShortcuts = { pins: FolderShortcut[]; frequent: FolderShortcut[] };
export const FOLDER_PINS_MAX = 30;
export const FOLDER_FREQUENT_MAX = 10;
/**
 * POST /fs/pins: `path` pinned — put before `before` (one of the pins),
 * else last; a pinned one moved there. Answered with the shortcuts.
 */
export type FolderPinRequest = { path: string; before?: string | null };
