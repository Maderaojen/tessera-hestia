// Moving or renaming a project's folder (搬移或改名資料夾,
// docs/specs/folder-move.md, ADR 0102). Optional and removable as a whole:
// a built-in module (api/src/extensions/folder-move/) with its routes under
// /api/folder-move; GET /meta lists FOLDER_MOVE_CAPABILITY while it is there.
//
// One flow, two uses: `move` renames the folder on disk and then updates
// every place that remembers a path inside it; `relink` is for a folder
// already moved outside Hestia, and only updates those places.
//
// Versioned: FOLDER_MOVE_VERSION is the answers' format. Fields are only
// added within a version; an app reads a field it doesn't know as absent,
// and an owner id it doesn't know by its id.
//
// relocatePath is the one rule for which paths a move touches, used by the
// host and the app alike: pure, no imports.

export const FOLDER_MOVE_MODULE_ID = 'folder-move';
export const FOLDER_MOVE_CAPABILITY = 'folder_move';
export type FolderMoveCapability = typeof FOLDER_MOVE_CAPABILITY;
export const FOLDER_MOVE_VERSION = 1;

export type FolderMoveMode = 'move' | 'relink';

/**
 * What a run of the owners did (FolderMoveResult.mode): a move or relink
 * above, or `reroot` (2026-12-19, only added): a project took another
 * folder as its root and its sessions that were at the old root, with
 * their CLI conversations, came along; no folder moved
 * (docs/plans/project-roots.md B4, POST /projects/:id/root). Asked for
 * only through the project, never through /api/folder-move.
 */
export type FolderRelocationMode = FolderMoveMode | 'reroot';

export type FolderMoveRequest = { mode: FolderMoveMode; from: string; to: string };

/** Why a move or relink is refused before anything is written. */
export const FOLDER_MOVE_ERRORS = [
  'folder_move_invalid',
  'folder_move_from_missing',
  'folder_move_from_still_there',
  'folder_move_to_exists',
  'folder_move_to_missing',
  'folder_move_to_parent_missing',
  'folder_move_into_itself',
  'folder_move_cross_device',
  'folder_move_busy',
  'folder_move_protected',
  'folder_move_not_found',
] as const;
export type FolderMoveError = (typeof FOLDER_MOVE_ERRORS)[number];

/** A session still running in the folder: why a move waits. */
export type FolderMoveBusySession = { sessionId: string; title: string; cwd: string };

/**
 * One owner of remembered paths (ADR 0102) and how many of its records a
 * move changes. `id` names it: `projects`, `sessions`, `folder-pins`,
 * `launch-settings`, `git-worktrees`, `conversations:<runtime>`, or a
 * module's own id. `count` 0 owners are left out of a plan.
 */
export type FolderMoveOwnerPlan = { id: string; count: number };

/** POST /api/folder-move/plan → nothing written yet. */
export type FolderMovePlan = {
  version: typeof FOLDER_MOVE_VERSION;
  mode: FolderMoveMode;
  from: string;
  to: string;
  owners: FolderMoveOwnerPlan[];
};

export type FolderMoveOwnerResult = {
  id: string;
  status: 'done' | 'failed' | 'pending';
  count: number;
  /** A fixed code for the log and the app's words; only when failed. */
  error?: string;
};

/** POST /api/folder-move and POST /api/folder-move/:id/retry. */
export type FolderMoveResult = {
  version: typeof FOLDER_MOVE_VERSION;
  id: string;
  mode: FolderRelocationMode;
  from: string;
  to: string;
  /** The folder itself: renamed (move), or already there (relink, reroot). */
  folder: 'moved' | 'linked';
  owners: FolderMoveOwnerResult[];
  /** Every owner done. */
  complete: boolean;
  at: string;
};

/**
 * A refusal's body, beside the HTTP status: Hestia's error body
 * (contract/errors.ts ApiErrorBody: `code`, `message`, `params`) and, for
 * folder_move_busy, the sessions still running there (`params.count`
 * says how many).
 */
export type FolderMoveRefusal = { code: FolderMoveError; message: string; params?: Record<string, string>; busy?: FolderMoveBusySession[] };

/**
 * The host's answer to a move, relink or retry asked of it (the core's
 * relocation/mover.ts, through ModuleHost.relocation): the value, or the
 * refusal and its HTTP status.
 */
export type FolderMoveOutcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409; refusal: FolderMoveRefusal };

function trimSlashes(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/**
 * Where `p` goes when `from` becomes `to`: `from` itself and every path
 * below it (split on path segments: `/a/foo` leaves `/a/foobar` alone),
 * null for anything else. Absolute POSIX paths.
 */
export function relocatePath(p: string, from: string, to: string): string | null {
  const path = trimSlashes(p);
  const a = trimSlashes(from);
  const b = trimSlashes(to);
  if (path === a) return b;
  if (!path.startsWith(a === '/' ? a : `${a}/`)) return null;
  // What follows `from`, from its '/' on; `/` itself as either end adds no second one.
  const rest = a === '/' ? path : path.slice(a.length);
  return b === '/' ? rest : b + rest;
}
