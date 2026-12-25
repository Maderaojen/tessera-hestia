import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { normalizeGitRemote } from '../contract/gitRemote.js';

// This host's archive as a paired host copies it (docs/specs/host-peers.md
// 第二層): which files there are, one file's
// bytes, and what the copy needs to tie them to projects (peer.json's
// projects and folders). Only reads, and only this host's own archive
// (the dialogue root): other hosts' copies are under another root
// (dialogue-peers/) and never served on.
//
// A file served is one listed: under the root after resolving, no symbolic
// link anywhere below the root, a regular file, named *.jsonl or
// *.recap.json. Anything else is "not there" — the caller answers 404.

/** What a served file may be named. */
const SHARED_SUFFIXES = ['.jsonl', '.recap.json'] as const;
/** How deep the archive's layouts go under the root (<host>/<cli>/<tmux>/<file>). */
const MAX_DEPTH = 4;

export type SharedFile = { path: string; size: number; mtimeMs: number };
export type SharedProject = { id: string; name: string; path: string | null; remote: string | null; deletedAt?: string };
export type SharedFolders = Record<string, { projectId?: string; cwd?: string }>;

const shared = (name: string) => !name.startsWith('.') && SHARED_SUFFIXES.some((suffix) => name.endsWith(suffix) && name.length > suffix.length);

/** Every file of the archive under `root` a peer may copy, by its path from the root ('/'-separated), in path order. */
export async function listSharedFiles(root: string): Promise<SharedFile[]> {
  const out: SharedFile[] = [];
  async function walk(dir: string, relative: string[], depth: number): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[dialogue-share] dialogue_archive_unreadable: ${dir} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < MAX_DEPTH) await walk(full, [...relative, entry.name], depth + 1);
      else if (entry.isFile() && shared(entry.name)) {
        try {
          const stat = await lstat(full);
          out.push({ path: [...relative, entry.name].join('/'), size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
        } catch { /* gone meanwhile */ }
      }
    }
  }
  await walk(root, [], 1);
  return out;
}

/**
 * The file at `relative` under `root`, when it is one listSharedFiles
 * would list: null otherwise (outside the root, through a link, another
 * kind of file, missing). `maxBytes` bigger is null too.
 */
export async function readSharedFile(root: string, relative: unknown, maxBytes: number): Promise<Buffer | null> {
  if (typeof relative !== 'string' || !relative || relative.includes('\0') || relative.includes('\\')) return null;
  const parts = relative.split('/');
  if (parts.length > MAX_DEPTH || parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) return null;
  if (!shared(parts[parts.length - 1]!)) return null;
  try {
    const realRoot = await realpath(root);
    const full = path.join(realRoot, ...parts);
    // Its real path is the one asked for: no link anywhere below the root.
    if ((await realpath(full)) !== full) return null;
    const stat = await lstat(full);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return await readFile(full);
  } catch {
    return null;
  }
}

export type ShareDescribeDeps = {
  /** Every project, the deleted ones too. */
  projects(): Promise<{ id: string; name: string; root: string | null; deletedAt: string | null }[]>;
  /** Every session, the trash's too. */
  sessions(): Promise<{ tmuxName: string; projectId?: string | null; cwd?: string | null }[]>;
  /** A folder's git remote (origin's, else the first); null when there is none. */
  remoteOf(folder: string): Promise<string | null>;
};

/**
 * The projects (each with its root and its normalized remote: no user or
 * password goes out) and the sessions' folders by tmux, as peer.json keeps
 * them.
 */
export async function describeShared(deps: ShareDescribeDeps): Promise<{ projects: SharedProject[]; folders: SharedFolders }> {
  const projects: SharedProject[] = [];
  for (const project of await deps.projects()) {
    const raw = project.root ? await deps.remoteOf(project.root) : null;
    projects.push({
      id: project.id, name: project.name, path: project.root,
      remote: raw ? normalizeGitRemote(raw) : null,
      ...(project.deletedAt ? { deletedAt: project.deletedAt } : {}),
    });
  }
  const folders: SharedFolders = {};
  for (const session of await deps.sessions()) {
    if (!session.tmuxName) continue;
    folders[session.tmuxName] = { ...(session.projectId ? { projectId: session.projectId } : {}), ...(session.cwd ? { cwd: session.cwd } : {}) };
  }
  return { projects, folders };
}
