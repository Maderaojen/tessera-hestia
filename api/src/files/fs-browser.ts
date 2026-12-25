import { realpath, readdir, stat, opendir } from 'node:fs/promises';
import path from 'node:path';
import { comparePathMatches, matchPathQuery, parsePathQuery, pathQueryNames, type PathQueryMatch } from '@maderaojen/posix-path-picker';
import { HOME } from '../config.js';
import { PermissionPending, protectedFolders } from '../host-platform/protected-folders.js';

import type { DirEntry, DirListing, DirSearchEntry, DirSearch, SearchIncompleteReason } from '../contract/fs.js';
export type { DirEntry, DirListing, DirSearchEntry, DirSearch, SearchIncompleteReason } from '../contract/fs.js';

export class FsBrowserError extends Error {
  constructor(
    message: string,
    public readonly code: 'NOT_FOUND' | 'NOT_A_DIRECTORY' | 'FORBIDDEN' | 'PERMISSION_PENDING',
    // PERMISSION_PENDING: the guarded folder the system is asking about.
    public readonly folder?: string,
  ) {
    super(message);
  }
}

// Every caller is the single authenticated operator of this backend (see
// auth/index.ts), so the browsable root is intentionally the whole filesystem (the user's own
// workflow starts at $HOME and explicitly walks *up* past it). The only
// thing guarded against is `..`/symlink tricks producing a path outside of
// what `realpath` reports, and refusing to list a non-directory. A folder
// the system guards is read through protected-folders.ts, which stops
// waiting when nobody at the machine has answered yet.
export async function listDirectory(requestedPath: string, basePath = '/'): Promise<DirListing> {
  const input = requestedPath && requestedPath.trim().length > 0 ? requestedPath : HOME;
  const expanded = input === '~' ? HOME : input.startsWith('~/') ? path.join(HOME, input.slice(2)) : input;
  const absolute = path.resolve(basePath, expanded);
  return guarded(absolute, () => readListing(absolute));
}

/** Runs a read of `target`, reporting a guarded folder the system is still asking about. */
async function guarded<T>(target: string, read: () => Promise<T>): Promise<T> {
  try {
    return await protectedFolders().read(target, read);
  } catch (error) {
    if (error instanceof PermissionPending) throw new FsBrowserError(error.message, 'PERMISSION_PENDING', error.folder);
    throw error;
  }
}

async function readListing(absolute: string): Promise<DirListing> {

  let resolved: string;
  try {
    resolved = await realpath(absolute);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new FsBrowserError(`No such path: ${absolute}`, 'NOT_FOUND');
    }
    throw new FsBrowserError(`Cannot access: ${absolute}`, 'FORBIDDEN');
  }

  let dirents;
  try {
    dirents = await readdir(resolved, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') throw new FsBrowserError(`Not a directory: ${resolved}`, 'NOT_A_DIRECTORY');
    if (code === 'EACCES') throw new FsBrowserError(`Permission denied: ${resolved}`, 'FORBIDDEN');
    throw err;
  }

  const candidates = await Promise.all(
    dirents.map(async (d) => {
      const entryPath = path.join(resolved, d.name);
      if (!d.isDirectory() && !d.isSymbolicLink()) return null;
      // A symlink might point at a file, not a directory — only list it if
      // it resolves to a directory, and silently skip broken links. Each
      // folder's last change too (the picker's sort by date): the folder
      // itself is looked at, never what is in it; one that can't be is
      // listed without it.
      try {
        const target = await stat(entryPath);
        if (!target.isDirectory()) return null;
        return { name: d.name, path: entryPath, modifiedAt: target.mtime.toISOString() };
      } catch {
        return d.isDirectory() ? { name: d.name, path: entryPath } : null;
      }
    }),
  );

  const entries: DirEntry[] = candidates
    .filter((e): e is DirEntry => e !== null)
    .sort((a, b) => a.name.localeCompare(b.name));

  const parent = resolved === path.parse(resolved).root ? null : path.dirname(resolved);

  return { path: resolved, parent, entries };
}

export type SearchOptions = { signal?: AbortSignal; maxDirectories?: number; maxEntries?: number; maxResults?: number; timeoutMs?: number };

/**
 * Folders a search doesn't go into unless the query names them (`/node_modules/x`):
 * dependencies, version control, caches and build output (an iOS app's
 * build folder alone holds tens of thousands), and macOS's
 * Library. They hold thousands of folders nobody picks as a project and
 * would use up the search's limits. Still listed when they match.
 */
export const SEARCH_SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  'node_modules', '.git', '.hg', '.svn', '.cache', '.npm', '.pnpm-store', '.yarn', '__pycache__', '.venv', '.tox', '.gradle',
  'Pods', 'DerivedData', '.Trash', 'Library',
  'build', '.build', 'target', 'dist', 'coverage', '.vite', '.next', '.nuxt', '.turbo', '.parcel-cache', '.dart_tool',
]);

// Hidden folders too (an editor's extensions, a tool's state under the
// home folder): rarely a project, and many of them.
function skippedBySearch(name: string): boolean {
  return name.startsWith('.') || SEARCH_SKIPPED_FOLDERS.has(name);
}

/**
 * Finds folders by a path query (posix-path-picker's pathQuery, capability
 * filesystem_search_ranked): `/doc` is a folder whose name starts with
 * doc, at any depth; only where a term reaches the folder's own name, so
 * the folders under a match don't come along. Every match is ranked before
 * the best `maxResults` are kept.
 *
 * Streams entries sequentially: a huge directory cannot fan out stat work.
 * Never goes down into a folder the system guards unless the search starts
 * inside it: one of those can hold every read until someone answers at the
 * machine. Skips SEARCH_SKIPPED_FOLDERS and hidden folders the same way, without a reason: they
 * are outside what a search covers, like files.
 */
export async function searchDirectories(requestedPath: string, query: string, options: SearchOptions = {}): Promise<DirSearch> {
  const { signal, maxDirectories = 2000, maxEntries = 20000, maxResults = 100, timeoutMs = 1500 } = options;
  signal?.throwIfAborted();
  const expanded = requestedPath === '~' ? HOME : requestedPath.startsWith('~/') ? path.join(HOME, requestedPath.slice(2)) : requestedPath;
  let root: string;
  const absolute = path.resolve('/', expanded || HOME);
  try { root = await guarded(absolute, () => realpath(absolute)); }
  catch (error) {
    if (error instanceof FsBrowserError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new FsBrowserError(`No such path: ${requestedPath}`, 'NOT_FOUND');
    if (code === 'EACCES' || code === 'EPERM') throw new FsBrowserError(`Cannot access: ${requestedPath}`, 'FORBIDDEN');
    throw error;
  }
  const folders = protectedFolders();
  const rootFolder = folders.folderOf(root);
  const reasons = new Set<SearchIncompleteReason>();
  const parsed = parsePathQuery(query);
  const found: { entry: DirSearchEntry; path: string; match: PathQueryMatch }[] = [];
  const pending = [root];
  const deadline = Date.now() + timeoutMs;
  let directories = 0; let visitedEntries = 0;
  function bounded(): boolean {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) { reasons.add('timeout'); return true; }
    if (directories >= maxDirectories || visitedEntries >= maxEntries) { reasons.add('limit'); return true; }
    return false;
  }
  while (pending.length && !bounded()) {
    const current = pending.shift()!;
    directories++;
    let handle;
    try { handle = await guarded(current, () => opendir(current)); }
    catch (error) {
      if (error instanceof FsBrowserError && current === root) throw error;
      if (current === root) throw new FsBrowserError(`Cannot read directory: ${root}`, (error as NodeJS.ErrnoException).code === 'ENOTDIR' ? 'NOT_A_DIRECTORY' : 'FORBIDDEN');
      reasons.add('unreadable'); continue;
    }
    // opendir's iterator closes its handle even when limits break the loop.
    for await (const dirent of handle) {
      signal?.throwIfAborted();
      if (Date.now() >= deadline || visitedEntries >= maxEntries) { reasons.add(Date.now() >= deadline ? 'timeout' : 'limit'); break; }
      visitedEntries++;
      const entryPath = path.join(current, dirent.name);
      let isDirectory = dirent.isDirectory();
      if (dirent.isSymbolicLink()) {
        try { isDirectory = (await stat(entryPath)).isDirectory(); }
        catch { reasons.add('unreadable'); continue; }
        if (isDirectory) reasons.add('symlink');
      }
      if (!isDirectory) continue;
      const relativePath = path.relative(root, entryPath).split(path.sep).join('/');
      const match = matchPathQuery(relativePath, parsed);
      if (match) found.push({ entry: { name: dirent.name, path: entryPath, relativePath }, path: relativePath, match });
      if (dirent.isSymbolicLink()) continue;
      if (skippedBySearch(dirent.name) && !pathQueryNames(parsed, dirent.name)) continue;
      const folder = folders.folderOf(entryPath);
      if (folder && folder !== rootFolder) reasons.add('protected');
      else pending.push(entryPath);
    }
  }
  signal?.throwIfAborted();
  found.sort(comparePathMatches);
  if (found.length > maxResults) reasons.add('limit');
  const entries = found.slice(0, maxResults).map(({ entry }) => entry);
  return { path: root, entries, complete: reasons.size === 0, incompleteReasons: [...reasons] };
}
