import type { FolderMarks } from './fs.js';
import type { RepoFileContent } from './repo.js';

// raw sends the images RAW_IMAGE_TYPES (session-files.ts) names, by extension: the same list as sessions/:id/files/raw.

// The host's files, read-only, for the user's own login:
// a built-in extension, api/src/extensions/host-files/, with its routes
// under /api/host-files; GET /meta lists HOST_FILES_CAPABILITY while it is
// there. Without it a client reads through the older, narrower endpoints
// (repo/tree, repo/file, sessions/:id/files and …/files/raw), which this
// replaces for reading the work tree.
//
// What can't be read, in three tiers (§4.0):
// - always blocked: Hestia's own state and keys, the system's virtual
//   files and devices (/dev, /proc, /sys), anything not a regular file;
// - locked: the user's keys and logins, browsers, password managers, the
//   system's private data (§4.1), and files likely holding secrets by
//   their name (§4.2). Refused like the first tier unless this login
//   holds an unlock grant for that very path (hostFileUnlock.ts,
//   capability host_files_unlock); listings mark them `lockable: true`;
// - everything else the backend's user can read.
// Paths are absolute, as the host spells them; never `~`, `..` or `.`.

export const HOST_FILES_MODULE_ID = 'host-files';
export const HOST_FILES_CAPABILITY = 'host_files';
export type HostFilesCapability = typeof HOST_FILES_CAPABILITY;
/**
 * GET /host-files/download (one file, any kind) and GET /host-files/archive
 * (a folder as a .zip), added 2026-11-10: listed with HOST_FILES_CAPABILITY
 * by a backend that has them, so an older one's app hides 下載.
 */
export const HOST_FILES_DOWNLOAD_CAPABILITY = 'host_files_download';
export type HostFilesDownloadCapability = typeof HOST_FILES_DOWNLOAD_CAPABILITY;
/**
 * POST /host-files/folders (a new, empty folder; 2026-11-13): the module's
 * one write. Listed by a backend that has it, so an older one's app hides
 * 新增資料夾.
 */
export const HOST_FILES_MKDIR_CAPABILITY = 'host_files_mkdir';
export type HostFilesMkdirCapability = typeof HOST_FILES_MKDIR_CAPABILITY;

const MiB = 1024 * 1024;

/** Every number the reads are bounded by (§6): the only place they are set. */
export const HOST_FILES_LIMITS = {
  /** A path's UTF-8 length, and one segment's. */
  pathBytes: 4096,
  segmentBytes: 255,
  /** content: larger answers tooLarge (as sessions/:id/files). */
  textBytes: MiB,
  /** raw: larger is path_too_large. */
  rawBytes: 20 * MiB,
  rawLimitText: '20 MiB',
  /** list: entries answered, entries looked at (skipped ones count), symlinks resolved. */
  listEntries: 3000,
  listScanned: 10_000,
  listSymlinks: 200,
  listTimeoutMs: 5000,
  contentTimeoutMs: 5000,
  rawTimeoutMs: 15_000,
  /** Per login, per minute: list; content and raw together. */
  listPerMinute: 120,
  readsPerMinute: 120,
  /**
   * Reads under way at once: per login, the whole backend; and how long one
   * waits for its turn. The total stays below libuv's pool of 4 threads
   * (UV_THREADPOOL_SIZE isn't set): a read stuck in a system call keeps its
   * thread, and the rest of the backend (sessions, git, its own files) needs
   * the others. One per login, so one device stuck on a path leaves the other
   * slot to another (§6).
   */
  concurrentPerLogin: 1,
  concurrentTotal: 2,
  concurrencyWaitMs: 2000,
  /** places: disks listed at most; how long one place (Downloads, a mount root) is waited for before it is left out. */
  places: 20,
  placesTimeoutMs: 2000,
  /** A chat's file link outside the session's folders: how long its look (a stat, no open) is waited for before it stays text. */
  refTimeoutMs: 2000,
  /** content: how much of the text is looked at for a private key's header (§4.2). */
  keySniffBytes: 8 * 1024,
  /** download: larger is path_too_large; the whole answer within its time. */
  downloadBytes: 512 * MiB,
  downloadLimitText: '512 MiB',
  downloadTimeoutMs: 10 * 60_000,
  /**
   * archive: the files put in and their bytes before compression (more is
   * path_too_large, before anything is sent), how long finding them may
   * take, and the whole answer's time. Under the plain .zip's 4 GiB and
   * 65 535 entries.
   */
  archiveFiles: 20_000,
  archiveBytes: 512 * MiB,
  archiveLimitText: '512 MiB',
  archiveScanTimeoutMs: 20_000,
  archiveTimeoutMs: 10 * 60_000,
  /** folders: new folders per login, per minute. */
  foldersPerMinute: 30,
} as const;

/**
 * path_forbidden's `reason`: on the denied list; the system won't let the
 * backend read it; outside every project while the host setting is off;
 * changed between the check and the read. A path_forbidden without one
 * (GET /fs) reads as os_denied.
 */
export const HOST_FILES_FORBIDDEN_REASONS = ['denied', 'os_denied', 'outside_projects', 'changed'] as const;
export type HostFilesForbiddenReason = (typeof HOST_FILES_FORBIDDEN_REASONS)[number];

/** What a symlink in a listing leads to; `unknown` past the listing's symlink budget (opening it checks it fully). */
export type HostFileLinkTarget = 'dir' | 'file' | 'broken' | 'blocked' | 'unknown';

export type HostFileEntry = {
  name: string;
  /** Absolute: the listed folder's path and the name. */
  path: string;
  type: 'dir' | 'file' | 'symlink';
  /** Bytes, for files; for a sensitive file the only thing given besides its name. */
  size?: number;
  /** ISO time it last changed; not for sensitive or blocked entries. */
  modifiedAt?: string;
  target?: HostFileLinkTarget;
  /** On the denied list (or a symlink into it): listed by name, never opened. */
  blocked?: true;
  /** Likely holds secrets by its name or folder: listed, its contents never sent. */
  sensitive?: true;
  /** Blocked or sensitive in the tier a later unlock may open (§4.0); until then it shows a lock. */
  lockable?: true;
  /** A folder's (or a symlink to one): what it is to someone writing code (filesystem_marks; contract/fs.ts). */
  marks?: FolderMarks;
};

/** GET /host-files/list?path= */
export type HostFileListing = {
  /** As asked for. */
  path: string;
  /** The folder above, or null at `/`. */
  parent: string | null;
  /** Folders first, then the rest, by name. */
  entries: HostFileEntry[];
  /** Only the first entries read were kept (`limit`), or reading took too long (`timeout`). */
  truncated?: 'limit' | 'timeout';
};

/**
 * A place to start from (GET /host-files/places): the home folder, its
 * Downloads when there is one, each disk mounted where this system mounts
 * them (macOS /Volumes; Linux /media/<user>, /run/media/<user>, /mnt).
 * `name` is the folder's own (the app names home and Downloads itself).
 */
export type HostFilePlace = { kind: 'home' | 'downloads' | 'volume'; path: string; name: string };

/** GET /host-files/places: the home first, then Downloads, then the disks (at most HOST_FILES_LIMITS.places of them). */
export type HostFilePlaces = { home: string; places: HostFilePlace[] };

/** GET /host-files/content?path=: the shape of sessions/:id/files. */
export type HostFileContent = RepoFileContent & {
  /** As asked for. */
  absolute: string;
};

/** GET, PUT /host-files/settings: 允許查看專案以外的檔案 (§3). */
export type HostFilesSettings = {
  /** Off: only the projects' folders and the sessions' are read (path_forbidden, reason outside_projects). */
  outsideProjects: boolean;
};
export const HOST_FILES_SETTINGS_DEFAULT: HostFilesSettings = { outsideProjects: true };

/**
 * POST /host-files/folders: a new folder `name` in `parent` (absolute, as
 * the host spells it), one level, never a path. Not in a folder never read
 * or likely holding secrets, and not named like one (a `.ssh` in the home);
 * the setting 允許查看專案以外的檔案 doesn't apply (an empty folder shows
 * nothing, and is how a new project starts). Answers 201 with the new
 * folder's path; one already there is 409 path_exists.
 */
export type HostFolderCreate = { parent: string; name: string };
export type HostFolderCreated = { path: string; name: string };

/** Why a new folder's name can't be used; null when it can. */
export type HostFolderNameProblem = 'empty' | 'dot' | 'slash' | 'control' | 'too_long';

/**
 * A new folder's name as the host takes it: not empty, not `.` or `..`, no
 * `/`, no control character (NUL, a line break), at most 255 bytes in
 * UTF-8. The app trims the spaces at its ends and checks the same before
 * it asks.
 */
export function hostFolderNameProblem(name: string): HostFolderNameProblem | null {
  if (name.trim().length === 0) return 'empty';
  if (name === '.' || name === '..') return 'dot';
  if (name.includes('/')) return 'slash';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'control';
  if (new TextEncoder().encode(name).length > HOST_FILES_LIMITS.segmentBytes) return 'too_long';
  return null;
}

/** What was refused, by why (§9). */
export const HOST_FILES_BLOCK_REASONS = ['denied', 'sensitive', 'outside_projects', 'os_denied', 'changed', 'not_a_file', 'too_large', 'timeout', 'rate_limited'] as const;
export type HostFilesBlockReason = (typeof HOST_FILES_BLOCK_REASONS)[number];

/**
 * GET /host-files/archive?path=: the folder as a .zip, named after it. In
 * it: its files and folders below, less what is never read, what likely
 * holds secrets (by name, or opening like a private key), symlinks, and in
 * a git work tree what git ignores (its own `.git` too); elsewhere
 * `.git` and `node_modules` are left out. Headers say what was left out:
 * X-Hestia-Archive-Files (put in) and X-Hestia-Archive-Skipped (left out
 * as secrets or unreadable; ignored ones aren't counted).
 */
export const HOST_FILES_ARCHIVE_HEADERS = { files: 'X-Hestia-Archive-Files', skipped: 'X-Hestia-Archive-Skipped' } as const;

/** GET /host-files/stats: since the backend started; no paths. */
export type HostFilesStats = {
  since: string;
  /** download counts downloads and archives (a backend before 2026-11-10 has none). */
  reads: { list: number; content: number; raw: number; download?: number; folders?: number };
  blocked: Record<HostFilesBlockReason, number>;
};
