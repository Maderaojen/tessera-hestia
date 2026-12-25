import { lstat, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { relocatePath, type FolderMoveBusySession, type FolderMoveError, type FolderMoveRequest } from '../contract/folderMove.js';

// What is checked before a move or relink writes anything
// (docs/specs/folder-move.md §1 步驟 1), in this order: the request's
// paths, Hestia's own and the system's folders, `to` inside `from`, the
// folders on disk as the mode needs them, and the sessions still running
// there. Free of Express; the disk and the sessions are handed in. The
// core's (mover.ts runs them): the folder-move module's routes and a
// project's folder renamed (PATCH /projects/:id) are checked alike.

export type FolderMoveChecks = {
  /** The user's home folder: it and the folders holding it are never moved. */
  home: string;
  /** Hestia's own folders (wiring.ts ownFolders). */
  ownFolders(): readonly string[];
  /** The sessions whose tmux is open in the folder or below. */
  busy(folder: string): Promise<FolderMoveBusySession[]>;
};

export type CheckOutcome =
  | { ok: true; request: FolderMoveRequest }
  | { ok: false; status: 400 | 403 | 409; error: FolderMoveError; busy?: FolderMoveBusySession[] };

/** Neither these nor a folder holding them is moved. */
const SYSTEM_ROOTS = ['/Applications', '/Library', '/System', '/Users', '/Volumes', '/bin', '/boot', '/cores', '/dev', '/etc', '/home', '/lib', '/lib64', '/media', '/mnt', '/nix', '/opt', '/private', '/proc', '/root', '/run', '/sbin', '/snap', '/srv', '/sys', '/tmp', '/usr', '/var'];
/** Nothing inside these either: the system's own. */
const SYSTEM_TREES = ['/Applications', '/Library', '/System', '/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/private/etc', '/private/var/db', '/proc', '/run', '/sbin', '/sys', '/usr'];

const MAX_PATH = 4096;

/** `p` is `folder` or inside it. */
const within = (p: string, folder: string) => relocatePath(p, folder, folder) !== null;

/** An absolute path as written: normalized, no trailing slash, no NUL; null otherwise. */
export function cleanPath(value: string): string | null {
  if (!value.startsWith('/') || value.length > MAX_PATH || value.includes('\0')) return null;
  const trimmed = value.length > 1 ? value.replace(/\/+$/, '') : value;
  return path.posix.normalize(trimmed) === trimmed ? trimmed : null;
}

/** Whether moving `p` (or moving something to it) would touch Hestia's, the home's or the system's own. */
export function isProtected(p: string, home: string, own: readonly string[]): boolean {
  if (p === '/' || within(home, p)) return true;
  if (own.some((folder) => within(p, folder) || within(folder, p))) return true;
  if (SYSTEM_ROOTS.some((root) => within(root, p))) return true;
  return SYSTEM_TREES.some((tree) => within(p, tree));
}

const body = z.object({ mode: z.enum(['move', 'relink']), from: z.string(), to: z.string() });

const lstatOf = (target: string) => lstat(target).catch(() => null);

export async function checkMove(raw: unknown, deps: FolderMoveChecks): Promise<CheckOutcome> {
  const parsed = body.safeParse(raw);
  const from = parsed.success ? cleanPath(parsed.data.from) : null;
  const to = parsed.success ? cleanPath(parsed.data.to) : null;
  if (!parsed.success || !from || !to || from === to) return { ok: false, status: 400, error: 'folder_move_invalid' };
  const { mode } = parsed.data;
  const own = deps.ownFolders();
  if (isProtected(from, deps.home, own) || isProtected(to, deps.home, own)) return { ok: false, status: 403, error: 'folder_move_protected' };
  if (within(to, from)) return { ok: false, status: 400, error: 'folder_move_into_itself' };

  const source = await lstatOf(from);
  const target = await lstatOf(to);
  if (mode === 'move') {
    // A link is not the folder: renaming it would move only the link.
    if (!source?.isDirectory()) return { ok: false, status: 409, error: 'folder_move_from_missing' };
    if (target) return { ok: false, status: 409, error: 'folder_move_to_exists' };
    const parent = await stat(path.dirname(to)).catch(() => null);
    if (!parent?.isDirectory()) return { ok: false, status: 409, error: 'folder_move_to_parent_missing' };
    // rename(2) can't cross file systems; said now rather than when it fails (it is checked again then).
    if (parent.dev !== source.dev) return { ok: false, status: 409, error: 'folder_move_cross_device' };
  } else {
    if (source) return { ok: false, status: 409, error: 'folder_move_from_still_there' };
    if (!(await stat(to).catch(() => null))?.isDirectory()) return { ok: false, status: 409, error: 'folder_move_to_missing' };
  }

  const busy = await deps.busy(from);
  if (busy.length > 0) return { ok: false, status: 409, error: 'folder_move_busy', busy };
  return { ok: true, request: { mode, from, to } };
}
