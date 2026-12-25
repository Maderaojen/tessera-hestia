import type { TextAttachment } from '../../contract/attachments.js';
import type { FolderMoveBusySession, FolderMoveMode, FolderMoveOutcome, FolderMoveOwnerPlan, FolderMoveRequest, FolderMoveResult } from '../../contract/folderMove.js';
import type { OutsideFileRef } from '../../files/outside-refs.js';

// The host's files: reading and making them, this install's own paths, and
// moving a folder with every record of it.
// Part of the module host's types: modules reach it through ../types.ts.

/** How far a path is off the reading list (denied-paths/index.ts). Version 4. */
export type ModuleDeniedTier = 'always' | 'locked';

/** A file by its identity, as fs.stat gives it. Version 4. */
export type ModuleFileIdentity = { dev: number | bigint; ino: number | bigint };

/** Why ModuleHost.files.createFolder made no folder (files/create-folder.ts). */
export type ModuleCreateFolderRefusal = {
  code: 'path_not_found' | 'path_not_a_directory' | 'path_forbidden' | 'path_sensitive' | 'path_exists';
  /** The path the refusal is about, as asked. */
  asked: string;
  reason: 'denied' | 'os_denied' | 'changed' | null;
  tier: ModuleDeniedTier | null;
};

/**
 * What a module says of an absolute path a chat mentions outside every
 * folder the session reads: a file (with
 * its size) the module serves, missing, not a file, or blocked (likely
 * secrets, the denied list). Never read from the file's bytes.
 */
export type ModuleFileRef = OutsideFileRef;

/** A folder moved (ModuleHost.paths.onRelocate): `from` and its paths below go to `to`. */
export type ModulePathMove = { mode: FolderMoveMode; from: string; to: string };

/**
 * A module's owner of remembered paths (ADR 0102): `map` says where a path
 * goes (null: not in the moved folder); `plan` counts the module's records
 * it would change and writes nothing, `apply` changes them in the module's
 * own write turn and counts. A failure throws (an Error whose `code` is a
 * fixed code says why); the other owners go on.
 */
export type ModulePathOwner = {
  id: string;
  plan(map: (p: string) => string | null, move: ModulePathMove): Promise<number>;
  apply(map: (p: string) => string | null, move: ModulePathMove): Promise<number>;
};

/** Reading the host's files (denied-paths/index.ts, host-platform/protected-folders.ts). Version 4. */
export type ModuleFilesPort = {
  /**
   * Whether a path is on the list never read: 'always' (never), 'locked'
   * (not while the list is locked), null when not on it. With `real` (its
   * realpath) that is checked too, by path and by identity.
   */
  deniedTier(target: string, real?: string): Promise<ModuleDeniedTier | null>;
  /** The same for a file by its identity (an open file's or a stat's dev and ino). */
  deniedIdentityTier(identity: ModuleFileIdentity): Promise<ModuleDeniedTier | null>;
  /** Reads the accounts' homes again, so their login files join the list. */
  refreshAccountHomes(): Promise<void>;
  /**
   * macOS's guarded folders: returns once the folder `target` is (in) has
   * its question answered; throws at once while it is asked (an error
   * `pendingFolder` knows).
   */
  ensureReadable(target: string): Promise<void>;
  /** The guarded folder `target` is or is in, or null. */
  guardedFolderOf(target: string): string | null;
  /** The guarded folder an error from ensureReadable waits on, or null for any other error. */
  pendingFolder(error: unknown): string | null;
  /** Makes `dir` and any missing parents for this user only (0700); an existing folder is left as it is (files/privateFile.ts). */
  mkdirPrivate(dir: string): Promise<void>;
  /** Writes `content` to `file`, made or replaced, readable by this user only and never through a link at that name. */
  writePrivate(file: string, content: string): Promise<void>;
  /** Where reads stay when they keep to the projects (files/read-scope.ts), as realpaths. */
  scopeRoots(): Promise<string[]>;
  /**
   * Makes the empty folder `name` (one segment, contract
   * hostFolderNameProblem) in `parent`, the core's one way to make a
   * folder (files/create-folder.ts: never in a folder never read or
   * likely holding secrets, never recursive, taken back when it landed
   * elsewhere); its path as asked and its realpath. A refusal throws an
   * error createFolderRefusalOf reads. Version 4 (2026-12-19, only added).
   */
  createFolder(parent: string, name: string): Promise<{ path: string; real: string }>;
  /** Why createFolder refused (`reason` for path_forbidden), or null for any other error. */
  createFolderRefusalOf(error: unknown): ModuleCreateFolderRefusal | null;
  /**
   * What these folders of `listed` are to someone writing code (contract
   * fs.ts FolderMarks: a repo, a project's folder, sessions started
   * there), by path; a folder with none is left out (files/folder-marks.ts).
   * Version 4 (2026-11-17, only added; optional as projects.folders is:
   * without it a listing carries no marks).
   */
  folderMarks?(listed: string, folders: readonly string[]): Promise<Map<string, import('../../contract/fs.js').FolderMarks>>;
};

/** Paths of this install. Version 4. */
export type ModulePathsPort = {
  /** The user's home folder. */
  home: string;
  /** Where uploads are kept, a folder a session's id names. */
  uploads: string;
  /** The user's own program folder (~/.local/bin), where install.sh puts programs. */
  userBin: string;
  /** The `hestia` command's name on this install (hestia-dev for dev). */
  command: string;
  /**
   * Registers the module's owner of the paths it keeps, so moving or
   * renaming a folder updates them too (ADR 0102); returns the
   * unregister. Version 4 (2026-12-08, only added; optional: a host
   * without it moves nothing of the module's).
   */
  onRelocate?(owner: ModulePathOwner): () => void;
  /**
   * Whether `p` is in a folder being moved (from just before its rename
   * until every owner has the new path): a module's sweep that finds a
   * folder missing waits while this is true, not taking it as gone.
   * Version 4 (2026-12-08, only added, optional).
   */
  moving?(p: string): boolean;
};

/**
 * Moving or renaming a folder (ADR 0102), for
 * the folder-move module: every registered owner's plan and apply (a
 * move's rename is `before`, run first in the same turn), journalled
 * in the state folder so a retry runs only the failed. Version 4
 * (2026-12-08, only added; optional: without it there is no moving).
 */
export type ModuleRelocationPort = {
  /**
   * A move or relink as asked (a FolderMoveRequest as sent), checked
   * (docs/specs/folder-move.md §1 步驟 1: its paths, Hestia's own and the
   * system's folders, the disk, the sessions still running there) and
   * what each owner would change; nothing written. The core's checks
   * (relocation/checks.ts), so a project's renamed folder is checked
   * alike. Version 4 (2026-12-19, only added).
   */
  planMove(raw: unknown): Promise<FolderMoveOutcome<{ request: FolderMoveRequest; owners: FolderMoveOwnerPlan[] }>>;
  /** The same checks, then the rename (`move`) and every owner, one move at a time. Version 4 (2026-12-19, only added). */
  move(raw: unknown): Promise<FolderMoveOutcome<FolderMoveResult>>;
  /** retry, in the same turn as the moves; folder_move_not_found when there is no such run. Version 4 (2026-12-19, only added). */
  retryMove(id: string): Promise<FolderMoveOutcome<FolderMoveResult>>;
  /** What each owner would change (none-to-change left out); nothing written. */
  plan(move: ModulePathMove): Promise<FolderMoveOwnerPlan[]>;
  run(move: ModulePathMove, before?: () => Promise<void>): Promise<FolderMoveResult>;
  /** The failed owners of that run again; null when there is no such run. */
  retry(id: string): Promise<FolderMoveResult | null>;
  /** The sessions whose tmux is open in `folder` or below. */
  busy(folder: string): Promise<FolderMoveBusySession[]>;
  /** Hestia's own folders (its program, state, the CLIs' homes), never moved. */
  ownFolders(): string[];
};

/**
 * The uploads a text refers to by their paths on this machine (as a
 * composer's message does: an upload's promptText), each with where its
 * path sits in the text — what a client shows as a thumbnail or a file's
 * name instead (contract/attachments.ts). Version 4 (2026-12-17, 工單
 * Q-T920, only added; optional: without it a module's text shows its
 * paths as they are).
 */
export type ModuleAttachmentsPort = {
  inText(text: string): TextAttachment[];
};
