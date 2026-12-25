import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, readlink, realpath, stat, type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { foldPath, isSensitivePath, readBoundedFile } from '@maderaojen/fs-guard';
import type { ErrorCode, ErrorParams } from '../../contract/errors.js';
import { HOST_FILES_LIMITS, type HostFileContent, type HostFolderCreated, type HostFileEntry, type HostFileListing, type HostFilesBlockReason, type HostFilesForbiddenReason, type HostFilesSettings } from '../../contract/hostFiles.js';
import { RAW_IMAGE_TYPES } from '../../contract/session-files.js';
import { t, type MessageKey } from '../../i18n/index.js';
import type { ModuleDeniedTier as DeniedTier, ModuleHost } from '../../module-host/types.js';
import type { ProjectScope } from './scope.js';
import type { UnlockGrant, UnlockGrantLookup } from './unlock/grants.js';

// Reading one path of the host (§5): a
// folder's one level, a file's text, an image's bytes. Every read goes
// the same way:
//   1. the path as sent (paths.ts);
//   2. the denied list as written — before anything on disk, so a denied
//      folder never makes macOS ask its question;
//   3. a folder the system guards: its question answered first, or
//      its pending error at once (ModuleHost files.ensureReadable) — for
//      the path as written, and for where it leads when it is a symlink
//      (its readlink, before the realpath that would follow it);
//   4. realpath, and step 3 again for the realpath (a folder above was a
//      symlink into a guarded one); 5. the list again (as written, by
//      realpath and by identity — firmlinks, bind mounts, hard links),
//      likely secrets (as written and by realpath; after the list, which
//      wins), and the projects' folders while the host setting is off;
//   6. open with O_NOFOLLOW (the last part swapped for a symlink fails)
//      and O_NONBLOCK (a FIFO swapped in doesn't wait); 7. fstat: a regular
//      file, within its limit; 8. realpath and identity again: still the
//      file checked, and not a denied file's hard link;
//   9. read, bounded; content also refuses text that opens like a private key.
// What remains (a folder above swapped and back between 4 and 8) needs
// write access to it; it is accepted (§5.3). A listing never asks: a
// symlink in it that leads into a guarded folder not yet answered is
// `target: 'unknown'`, without a realpath or stat of it (§5.4).
//
// A locked path (the locked tier, a likely secret by name, a file opening
// like a private key) is read only with an unlock grant: this login's, for its realpath and
// kind, and — checked on what was opened or listed — its (dev, ino). The
// always-blocked tier never looks at grants. Without `login` (archives,
// a chat's file links) nothing is unlocked.

export type HostFilesLimits = { -readonly [K in keyof typeof HOST_FILES_LIMITS]: (typeof HOST_FILES_LIMITS)[K] extends number ? number : string };

/** Test seams: run between the steps, to swap a file or hold a read. */
export type HostFilesHooks = {
  /** After step 5, before the open. */
  afterCheck?(real: string): Promise<void> | void;
  /** After step 7 (the fstat), before the re-check. */
  afterOpen?(real: string): Promise<void> | void;
  /** Before the bytes are read. */
  beforeRead?(): Promise<void> | void;
  /** Before each entry of a listing. */
  listEntry?(): Promise<void> | void;
};

export class HostFileError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    // What the refusal counts as (§9), or null for one not counted (not found, a bad request).
    public readonly block: HostFilesBlockReason | null,
    message: string,
    public readonly params?: ErrorParams,
  ) {
    super(message);
  }
}

function text(key: MessageKey, asked: string): string {
  return t(key, { path: asked });
}

const FORBIDDEN_TEXT: Record<HostFilesForbiddenReason, MessageKey> = {
  denied: 'hostFiles.error.denied',
  os_denied: 'hostFiles.error.osDenied',
  outside_projects: 'hostFiles.error.outsideProjects',
  changed: 'hostFiles.error.changed',
};
const forbidden = (asked: string, reason: HostFilesForbiddenReason, tier: DeniedTier | null = null) =>
  new HostFileError(403, 'path_forbidden', reason, text(FORBIDDEN_TEXT[reason], asked), {
    reason, ...(tier === 'locked' ? { lockable: 'true' } : {}),
  });
const sensitive = (asked: string) => new HostFileError(403, 'path_sensitive', 'sensitive', text('hostFiles.error.sensitive', asked), { lockable: 'true' });
const notFound = (asked: string) => new HostFileError(404, 'path_not_found', null, text('hostFiles.error.notFound', asked));
const notAFile = (asked: string) => new HostFileError(400, 'path_not_a_file', 'not_a_file', text('hostFiles.error.notAFile', asked));
const notADirectory = (asked: string) => new HostFileError(400, 'path_not_a_directory', null, text('hostFiles.error.notADirectory', asked));

/** Unexpected: the router answers internal_error and logs only `code`. */
export class HostFileFailure extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

function errnoOf(error: unknown): string {
  return (error as NodeJS.ErrnoException)?.code ?? 'unknown';
}

// A realpath, open, lstat or opendir that failed, as the API says it.
function fromErrno(error: unknown, asked: string, onLoop: 'not_found' | 'changed' = 'not_found'): Error {
  if (error instanceof HostFileError) return error;
  const code = errnoOf(error);
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG') return notFound(asked);
  if (code === 'ELOOP') return onLoop === 'changed' ? forbidden(asked, 'changed') : notFound(asked);
  if (code === 'EACCES' || code === 'EPERM') return forbidden(asked, 'os_denied');
  if (code === 'ENXIO' || code === 'EOPNOTSUPP' || code === 'ENODEV' || code === 'ENOTSUP') return notAFile(asked);
  // Opening a Unix socket: macOS answers EOPNOTSUPP, which Node doesn't
  // name ("Unknown system error -102"; host-platform-caveats
  // macos.open-socket-errno); Linux ENXIO.
  const errno = (error as NodeJS.ErrnoException)?.errno;
  if (errno !== undefined && [os.constants.errno.EOPNOTSUPP, os.constants.errno.ENXIO, os.constants.errno.ENOTSUP].includes(-errno)) return notAFile(asked);
  return new HostFileFailure(code);
}

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|openssh-key-v1/;

/** Whether the bytes open like a private key, whatever the file is named (§4.2). */
export function looksLikePrivateKey(head: Uint8Array): boolean {
  return PRIVATE_KEY.test(Buffer.from(head).toString('latin1'));
}

export function rawTypeOf(target: string): string | null {
  const name = path.basename(target).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? RAW_IMAGE_TYPES[name.slice(dot + 1)] ?? null : null;
}

export type ReaderDeps = {
  limits: HostFilesLimits;
  settings: () => Promise<HostFilesSettings>;
  scope: ProjectScope;
  /** macOS's guarded folders: ModuleHost files.ensureReadable (throws its pending error). */
  ensure: (target: string) => Promise<void>;
  /** The guarded folder `target` is or is in, or null: ModuleHost files.guardedFolderOf. */
  folderOf: (target: string) => string | null;
  /** The list never read, and telling ensure's pending error (ModuleHost files). */
  files: Pick<ModuleHost['files'], 'deniedTier' | 'deniedIdentityTier' | 'pendingFolder' | 'createFolder' | 'createFolderRefusalOf'>;
  /** The files git lists in a folder (ModuleHost git.listFiles). */
  git: Pick<ModuleHost['git'], 'listFiles'>;
  hooks: HostFilesHooks;
  now: () => number;
  /** Unlock grants (host-file-unlock); none means nothing locked opens. */
  grants?: UnlockGrantLookup;
};

/** What an unlock would open (lockTarget): the path's realpath and identity now. */
export type LockTarget = { real: string; dev: bigint; ino: bigint; kind: 'file' | 'dir' };

export type RawFile = { type: string; handle: FileHandle; size: number; name: string };

/** One file found for an archive: its name inside, where it is, and what it was when found. */
export type ArchiveFile = { name: string; asked: string; real: string; size: number; modified: Date };
/** A folder found for an archive (kept so empty ones come along). */
export type ArchiveFolder = { name: string; modified: Date };
export type ArchivePlan = { name: string; folders: ArchiveFolder[]; files: ArchiveFile[]; bytes: number; skipped: number };

export type HostFilesReader = {
  /** `login`: the login's digest, whose unlock grants count (none: nothing locked opens). */
  list(asked: string, login?: string | null): Promise<HostFileListing>;
  content(asked: string, login?: string | null): Promise<HostFileContent>;
  /** The image open and checked; the caller streams it and closes the handle. */
  raw(asked: string, login?: string | null): Promise<RawFile>;
  /** Any file, open and checked (a private key's opening refused); the caller streams it and closes it. */
  download(asked: string, login?: string | null): Promise<RawFile>;
  /**
   * What unlocking `asked` would open: null when it isn't locked (read it
   * as it is); throws as a read would (not found, the always-blocked tier
   * — never lockable —, outside the projects while the setting is off).
   */
  lockTarget(asked: string): Promise<LockTarget | null>;
  /** What a folder's .zip holds (contract hostFiles.ts, HOST_FILES_ARCHIVE_HEADERS), found and checked; nothing open yet. */
  archive(asked: string): Promise<ArchivePlan>;
  /** One file of an archive's plan, opened again and checked again; null when it has changed or now looks like a key (left out). */
  openArchived(file: ArchiveFile): Promise<FileHandle | null>;
  /**
   * What a path a chat mentions would be if opened (ModuleFileRef): the
   * same checks as content, a stat and never an open, and never a
   * guarded folder's question — one not answered yet is null, as is a
   * path refused for being outside the projects or by the system.
   */
  probe(asked: string): Promise<HostFileProbe | null>;
  /**
   * A new, empty folder `name` (already checked: contract
   * hostFolderNameProblem) in `parent`: the parent checked as a listing is,
   * its likely secrets too (a project's `.git`), but not the setting
   * 允許查看專案以外的檔案; the new path not on the denied list nor named
   * like a secret; one already there is path_exists.
   */
  createFolder(parent: string, name: string): Promise<HostFolderCreated>;
};

export type HostFileProbe = { status: 'file'; size: number } | { status: 'missing' | 'not_file' | 'blocked' };

/** Thrown inside probe instead of asking a guarded folder's question. */
class NotAsked extends Error {}

// Left out of an archive outside a git work tree (in one, git's own ignores decide).
const ARCHIVE_SKIPPED_FOLDERS = new Set(['.git', 'node_modules']);

const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

export function createHostFilesReader(deps: ReaderDeps): HostFilesReader {
  const { limits, hooks } = deps;
  // Guarded folders whose question an ensure here has seen answered (it
  // returned, or the folder's read failed: an answer either way). A
  // listing follows a symlink only into these.
  const answered = new Set<string>();
  const unanswered = (target: string) => {
    const folder = deps.folderOf(target);
    return folder !== null && !answered.has(folder);
  };

  const { deniedTier, deniedIdentityTier } = deps.files;
  // Step 3 for one path: the pending error goes through (503); the
  // guarded folder's own read failing (denied) is os_denied.
  async function ensure(target: string, asked: string, ask = true): Promise<void> {
    if (!ask) {
      if (unanswered(target)) throw new NotAsked();
      return;
    }
    try {
      await deps.ensure(target);
    } catch (error) {
      if (deps.files.pendingFolder(error) !== null) throw error;
      const folder = deps.folderOf(target);
      if (folder) answered.add(folder);
      throw fromErrno(error, asked);
    }
    const folder = deps.folderOf(target);
    if (folder) answered.add(folder);
  }

  // Where a symlink leads, read without following it; null when it isn't one.
  async function linkTarget(link: string): Promise<string | null> {
    try {
      return path.resolve(path.dirname(link), await readlink(link));
    } catch {
      return null;
    }
  }

  // Steps 2–5's one way to a path's realpath, for a read (check) and for
  // what an unlock would open (lockTarget): the list as written, the
  // guarded folders' questions (as written, where a symlink leads, by
  // realpath), then the list by realpath. The always-blocked tier never
  // gets past it. `lockedToo`: a path locked as written goes on (else it
  // is refused here, before anything on disk). `ask: false`: see check.
  type Located = { real: string; written: DeniedTier | null; resolved: DeniedTier | null };
  async function locate(asked: string, { lockedToo, ask = true }: { lockedToo: boolean; ask?: boolean }): Promise<Located> {
    const written = await deniedTier(asked);
    if (written === 'always' || (written && !lockedToo)) throw forbidden(asked, 'denied', written);
    await ensure(asked, asked, ask);
    // A symlink into a guarded folder: asked about before the realpath follows it.
    const leads = await linkTarget(asked);
    if (leads) await ensure(leads, asked, ask);
    let real: string;
    try {
      real = await realpath(asked);
    } catch (error) {
      throw fromErrno(error, asked);
    }
    // A folder above it led there: asked about before the open.
    await ensure(real, asked, ask);
    const resolved = await deniedTier(asked, real);
    if (resolved === 'always') throw forbidden(asked, 'denied', resolved);
    return { real, written, resolved };
  }

  // Kept to the projects' folders while the setting is off.
  async function requireInScope(asked: string, real: string): Promise<void> {
    if (!(await deps.settings()).outsideProjects && !(await deps.scope.contains(real))) throw forbidden(asked, 'outside_projects');
  }

  // Steps 2–5: the realpath, and when it is locked, the error to answer
  // unless a grant (the one found, if any) holds for what is opened.
  // `ask: false` (probe): a guarded folder not answered yet throws NotAsked instead.
  // `scope: false` (a new folder): not kept to the projects while the setting is off.
  // A new folder's parent is checked without `login`: an unlock grant never lets one be made.
  type Checked = { real: string; locked: HostFileError | null; grant: UnlockGrant | null };
  async function check(asked: string, options: { secrets: boolean; ask?: boolean; scope?: boolean; login?: string | null; kind?: 'file' | 'dir' }): Promise<Checked> {
    const login = options.login ?? null;
    // A locked one is looked at further only for a login holding a grant (else no question is asked for it).
    const { real, written, resolved } = await locate(asked, { lockedToo: deps.grants?.any(login) ?? false, ask: options.ask });
    // After the list by realpath: a symlink into a denied folder is denied, whatever its name.
    let locked: HostFileError | null = null;
    if (written || resolved) locked = forbidden(asked, 'denied', 'locked');
    else if (options.secrets && (isSensitivePath(asked) || isSensitivePath(real))) locked = sensitive(asked);
    const grant = deps.grants?.find(login, real, options.kind ?? 'file') ?? null;
    if (locked && !grant) throw locked;
    if (options.scope !== false) await requireInScope(asked, real);
    return { real, locked, grant };
  }

  // Whether the grant is for what was opened or listed (the same (dev, ino)).
  const holds = (grant: UnlockGrant | null, info: BigIntStats) => grant !== null && grant.dev === info.dev && grant.ino === info.ino;

  // Step 8: the path still names what was opened (or listed); a locked
  // one (or a hard link to one) only under a grant for that very file.
  async function recheck(asked: string, checked: Checked, opened: BigIntStats): Promise<boolean> {
    const { real } = checked;
    const unlocked = holds(checked.grant, opened);
    if (checked.locked && !unlocked) throw checked.locked;
    let again: string;
    let current: BigIntStats;
    try {
      again = await realpath(asked);
      current = await stat(again, { bigint: true });
    } catch {
      throw forbidden(asked, 'changed');
    }
    if (foldPath(again) !== foldPath(real) || !sameFile(current, opened)) throw forbidden(asked, 'changed');
    const tier = await deniedIdentityTier(opened);
    if (tier === 'always' || (tier && !unlocked)) throw forbidden(asked, 'denied', tier);
    return unlocked;
  }

  // Step 6's open: never through a symlink, never waiting on a FIFO.
  const openToRead = (real: string) => open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  // Whether an open file's first bytes are a private key's.
  async function opensLikeKey(handle: FileHandle): Promise<boolean> {
    const head = Buffer.alloc(limits.keySniffBytes);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return looksLikePrivateKey(head.subarray(0, bytesRead));
  }

  // Steps 6–8 for a file; `unlocked` when a grant holds for it.
  async function openFile(asked: string, checked: Checked): Promise<{ handle: FileHandle; info: BigIntStats; unlocked: boolean }> {
    const { real } = checked;
    await hooks.afterCheck?.(real);
    let handle: FileHandle;
    try {
      handle = await openToRead(real);
    } catch (error) {
      throw fromErrno(error, asked, 'changed');
    }
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) throw notAFile(asked);
      await hooks.afterOpen?.(real);
      const unlocked = await recheck(asked, checked, info);
      return { handle, info, unlocked };
    } catch (error) {
      await handle.close();
      throw error instanceof HostFileError ? error : fromErrno(error, asked);
    }
  }

  async function content(asked: string, login: string | null = null): Promise<HostFileContent> {
    const checked = await check(asked, { secrets: true, login });
    const { handle, unlocked } = await openFile(asked, checked);
    try {
      await hooks.beforeRead?.();
      if ((await opensLikeKey(handle)) && !unlocked) throw sensitive(asked);
      const read = await readBoundedFile(handle, asked, { maxBytes: limits.textBytes });
      return { path: asked, rev: null, ...read, absolute: asked };
    } catch (error) {
      throw error instanceof HostFileError ? error : fromErrno(error, asked);
    } finally {
      await handle.close();
    }
  }

  async function raw(asked: string, login: string | null = null): Promise<RawFile> {
    const type = rawTypeOf(asked);
    if (!type) throw new HostFileError(415, 'unsupported_media', null, text('hostFiles.error.unsupportedMedia', asked));
    const checked = await check(asked, { secrets: true, login });
    const { handle, info } = await openFile(asked, checked);
    const size = Number(info.size);
    if (size > limits.rawBytes) {
      await handle.close();
      throw new HostFileError(413, 'path_too_large', 'too_large', text('hostFiles.error.tooLarge', asked), { limit: limits.rawLimitText, size: String(size) });
    }
    try {
      await hooks.beforeRead?.();
    } catch (error) {
      await handle.close();
      throw error;
    }
    return { type, handle, size, name: path.basename(asked) };
  }

  async function entryOf(asked: string, real: string, name: string, symlinks: { left: number }): Promise<HostFileEntry | null> {
    const entryAsked = asked === '/' ? `/${name}` : `${asked}/${name}`;
    const entryReal = path.join(real, name);
    let info: BigIntStats;
    try {
      info = await lstat(entryReal, { bigint: true });
    } catch {
      return null; // gone since the folder was read
    }
    const type = info.isDirectory() ? 'dir' : info.isFile() ? 'file' : info.isSymbolicLink() ? 'symlink' : null;
    // Sockets, FIFOs, devices: not listed (§4.3).
    if (!type) return null;
    let tier = (await deniedTier(entryAsked)) ?? (await deniedTier(entryReal));
    if (!tier && type !== 'symlink') tier = await deniedIdentityTier(info);
    let secret = isSensitivePath(entryAsked) || isSensitivePath(entryReal);
    let target: HostFileEntry['target'];
    if (type === 'symlink') {
      if (symlinks.left <= 0) target = 'unknown';
      else {
        symlinks.left -= 1;
        // Into a guarded folder not yet answered: following it could make
        // the system ask, and wait. Blocked by the list as written, else unknown.
        const leads = await linkTarget(entryReal);
        if (leads && unanswered(leads)) {
          const toTier = await deniedTier(leads);
          if (toTier) tier = tier === 'always' || toTier === 'always' ? 'always' : 'locked';
          target = toTier ? 'blocked' : 'unknown';
        } else {
          try {
            const to = await realpath(entryReal);
            if (unanswered(to)) target = 'unknown';
            else {
              const toInfo = await stat(to, { bigint: true });
              const toTier = (await deniedTier(to, to)) ?? (await deniedIdentityTier(toInfo));
              if (toTier) {
                target = 'blocked';
                tier = tier === 'always' || toTier === 'always' ? 'always' : 'locked';
              } else target = toInfo.isDirectory() ? 'dir' : toInfo.isFile() ? 'file' : 'broken';
              secret ||= isSensitivePath(to);
            }
          } catch {
            target = 'broken';
          }
        }
      }
    }
    const entry: HostFileEntry = { name, path: entryAsked, type };
    if (target) entry.target = target;
    if (tier) entry.blocked = true;
    if (secret) entry.sensitive = true;
    if (tier === 'locked' || (secret && !tier)) entry.lockable = true;
    if (type === 'file' && tier !== 'always') entry.size = Number(info.size);
    if (!tier && !secret) entry.modifiedAt = new Date(Number(info.mtimeMs)).toISOString();
    return entry;
  }

  async function list(asked: string, login: string | null = null): Promise<HostFileListing> {
    const checked = await check(asked, { secrets: false, login, kind: 'dir' });
    const { real } = checked;
    let before: BigIntStats;
    try {
      before = await lstat(real, { bigint: true });
    } catch (error) {
      throw fromErrno(error, asked);
    }
    if (!before.isDirectory()) throw notADirectory(asked);
    if (checked.locked && !holds(checked.grant, before)) throw checked.locked;
    const deadline = deps.now() + limits.listTimeoutMs;
    const entries: HostFileEntry[] = [];
    const symlinks = { left: limits.listSymlinks };
    let truncated: HostFileListing['truncated'];
    let scanned = 0;
    let dir;
    try {
      dir = await opendir(real);
    } catch (error) {
      if (errnoOf(error) === 'ENOTDIR') throw notADirectory(asked);
      throw fromErrno(error, asked);
    }
    // The iterator closes the folder, also when the loop breaks.
    for await (const dirent of dir) {
      if (deps.now() >= deadline) { truncated = 'timeout'; break; }
      if (entries.length >= limits.listEntries || scanned >= limits.listScanned) { truncated = 'limit'; break; }
      scanned += 1;
      await hooks.listEntry?.();
      // Sockets, FIFOs, devices are skipped without a look; an unknown type is looked at.
      if (!dirent.isDirectory() && !dirent.isFile() && !dirent.isSymbolicLink() && (dirent.isSocket() || dirent.isFIFO() || dirent.isCharacterDevice() || dirent.isBlockDevice())) continue;
      const entry = await entryOf(asked, real, dirent.name, symlinks);
      if (entry) entries.push(entry);
    }
    let after: BigIntStats;
    try {
      const again = await realpath(asked);
      if (foldPath(again) !== foldPath(real)) throw forbidden(asked, 'changed');
      after = await lstat(again, { bigint: true });
    } catch (error) {
      throw error instanceof HostFileError ? error : forbidden(asked, 'changed');
    }
    if (!sameFile(after, before)) throw forbidden(asked, 'changed');
    entries.sort((a, b) => Number(b.type === 'dir' || b.target === 'dir') - Number(a.type === 'dir' || a.target === 'dir') || a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { path: asked, parent: asked === '/' ? null : path.dirname(asked), entries, ...(truncated ? { truncated } : {}) };
  }

  async function download(asked: string, login: string | null = null): Promise<RawFile> {
    const checked = await check(asked, { secrets: true, login });
    const { handle, info, unlocked } = await openFile(asked, checked);
    const size = Number(info.size);
    try {
      if (size > limits.downloadBytes) {
        throw new HostFileError(413, 'download_too_large', 'too_large', text('hostFiles.error.downloadTooLarge', asked), { limit: limits.downloadLimitText, size: String(size) });
      }
      await hooks.beforeRead?.();
      if ((await opensLikeKey(handle)) && !unlocked) throw sensitive(asked);
    } catch (error) {
      await handle.close();
      throw error instanceof HostFileError ? error : fromErrno(error, asked);
    }
    return { type: 'application/octet-stream', handle, size, name: path.basename(asked) };
  }

  // The files git would list under `real` (tracked, and untracked ones not
  // ignored), relative to it; null when it isn't in a work tree.
  async function gitFiles(real: string): Promise<Set<string> | null> {
    let listed: string[] | null;
    try {
      listed = await deps.git.listFiles(real);
    } catch {
      throw new HostFileFailure('git_failed');
    }
    return listed && new Set(listed);
  }

  async function archive(asked: string): Promise<ArchivePlan> {
    const { real } = await check(asked, { secrets: false });
    let top: BigIntStats;
    try {
      top = await lstat(real, { bigint: true });
    } catch (error) {
      throw fromErrno(error, asked);
    }
    if (!top.isDirectory()) throw notADirectory(asked);
    const tracked = await gitFiles(real);
    // The folders holding something git lists: the only ones walked into in a work tree.
    const trackedFolders = new Set<string>();
    for (const file of tracked ?? []) for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) trackedFolders.add(file.slice(0, at));
    const deadline = deps.now() + limits.archiveScanTimeoutMs;
    const root = path.basename(asked) || 'files';
    const plan: ArchivePlan = { name: root, folders: [], files: [], bytes: 0, skipped: 0 };
    // Over either limit, said as the one it went over.
    const tooBig = () => new HostFileError(413, 'download_too_large', 'too_large', text('hostFiles.error.archiveTooLarge', asked), { limit: limits.archiveLimitText, size: String(plan.bytes) });
    const tooMany = () => new HostFileError(413, 'download_too_large', 'too_large', text('hostFiles.error.archiveTooManyFiles', asked), { files: String(limits.archiveFiles), count: String(plan.files.length + 1) });
    // Breadth first, by name; every entry through the listing's own look (entryOf).
    const queue: { asked: string; real: string; inside: string }[] = [{ asked, real, inside: '' }];
    while (queue.length > 0) {
      const folder = queue.shift()!;
      let dir;
      try {
        dir = await opendir(folder.real);
      } catch {
        plan.skipped += 1;
        continue;
      }
      const names: string[] = [];
      for await (const dirent of dir) {
        if (deps.now() >= deadline) throw new HostFileError(504, 'path_read_timeout', 'timeout', t('hostFiles.error.timeout'));
        names.push(dirent.name);
      }
      names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const name of names) {
        if (deps.now() >= deadline) throw new HostFileError(504, 'path_read_timeout', 'timeout', t('hostFiles.error.timeout'));
        const inside = folder.inside ? `${folder.inside}/${name}` : name;
        const entry = await entryOf(folder.asked, folder.real, name, { left: 0 });
        if (!entry || entry.type === 'symlink') continue;
        if (entry.type === 'dir') {
          if (name === '.git' || (!tracked && ARCHIVE_SKIPPED_FOLDERS.has(name))) continue;
          if (entry.blocked || entry.sensitive) { plan.skipped += 1; continue; }
          if (tracked && !trackedFolders.has(inside)) continue;
          plan.folders.push({ name: `${root}/${inside}/`, modified: entry.modifiedAt ? new Date(entry.modifiedAt) : new Date() });
          queue.push({ asked: entry.path, real: path.join(folder.real, name), inside });
          continue;
        }
        if (tracked && !tracked.has(inside)) continue;
        if (entry.blocked || entry.sensitive) { plan.skipped += 1; continue; }
        const size = entry.size ?? 0;
        plan.bytes += size;
        if (plan.files.length >= limits.archiveFiles) throw tooMany();
        if (plan.bytes > limits.archiveBytes) throw tooBig();
        plan.files.push({ name: `${root}/${inside}`, asked: entry.path, real: path.join(folder.real, name), size, modified: entry.modifiedAt ? new Date(entry.modifiedAt) : new Date() });
      }
    }
    return plan;
  }

  async function openArchived(file: ArchiveFile): Promise<FileHandle | null> {
    let handle: FileHandle | null = null;
    try {
      ({ handle } = await openFile(file.asked, { real: file.real, locked: null, grant: null }));
      if (!(await opensLikeKey(handle))) return handle;
    } catch { /* left out of the archive */ }
    await handle?.close();
    return null;
  }

  async function probe(asked: string): Promise<HostFileProbe | null> {
    try {
      const { real } = await check(asked, { secrets: true, ask: false });
      const info = await stat(real);
      return info.isFile() ? { status: 'file', size: info.size } : { status: 'not_file' };
    } catch (error) {
      if (error instanceof NotAsked) return null;
      const known = fromErrno(error, asked);
      if (!(known instanceof HostFileError)) return null;
      if (known.code === 'path_not_found') return { status: 'missing' };
      if (known.code === 'path_sensitive' || known.block === 'denied') return { status: 'blocked' };
      if (known.code === 'path_not_a_file') return { status: 'not_file' };
      // Outside the projects while the setting is off, refused by the system, changed: not a link.
      return null;
    }
  }

  // The gate first (guarded folders, unlock grants never letting one be
  // made); then the core's own way to make a folder (ModuleHost files.createFolder).
  async function createFolder(parent: string, name: string): Promise<HostFolderCreated> {
    await check(parent, { secrets: true, scope: false });
    try {
      const made = await deps.files.createFolder(parent, name);
      return { path: made.path, name };
    } catch (error) {
      const refusal = deps.files.createFolderRefusalOf(error);
      if (!refusal) throw fromErrno(error, parent);
      const { asked } = refusal;
      if (refusal.code === 'path_exists') throw new HostFileError(409, 'path_exists', null, text('hostFiles.error.exists', asked));
      if (refusal.code === 'path_not_found') throw notFound(asked);
      if (refusal.code === 'path_not_a_directory') throw notADirectory(asked);
      if (refusal.code === 'path_sensitive') throw sensitive(asked);
      throw forbidden(asked, refusal.reason ?? 'denied', refusal.tier);
    }
  }

  // Steps 2–5 as content's, without the grants; then what a grant would
  // hold: the file or folder's (dev, ino), and whether it is locked at all
  // (its tier, a likely secret's name for a file, a file opening like a
  // private key).
  async function lockTarget(asked: string): Promise<LockTarget | null> {
    const { real, written, resolved } = await locate(asked, { lockedToo: true });
    let info: BigIntStats;
    try {
      info = await stat(real, { bigint: true });
    } catch (error) {
      throw fromErrno(error, asked);
    }
    if (!info.isFile() && !info.isDirectory()) throw notAFile(asked);
    const kind = info.isDirectory() ? 'dir' : 'file';
    const identity = await deniedIdentityTier(info);
    if (identity === 'always') throw forbidden(asked, 'denied', identity);
    await requireInScope(asked, real);
    let locked = !!written || !!resolved || !!identity;
    if (!locked && kind === 'file') locked = isSensitivePath(asked) || isSensitivePath(real) || (await fileOpensLikeKey(real));
    return locked ? { real, dev: info.dev, ino: info.ino, kind } : null;
  }

  async function fileOpensLikeKey(real: string): Promise<boolean> {
    let handle: FileHandle | null = null;
    try {
      handle = await openToRead(real);
      if (!(await handle.stat()).isFile()) return false;
      return await opensLikeKey(handle);
    } catch {
      return false;
    } finally {
      await handle?.close();
    }
  }

  return { list, content, raw, download, archive, openArchived, probe, createFolder, lockTarget };
}
