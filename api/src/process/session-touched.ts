import { realpath } from 'node:fs/promises';
import { FileGuardError } from '@maderaojen/fs-guard';
import type { RepoTouchedFile, RepoTouchedFiles } from '../contract/repo.js';
import { projectRoots } from '../files/project-roots.js';
import { resolveInsideRoot, resolveProjectRoot } from '../files/repo-paths.js';
import { readChangesSince } from '../git/repo-files.js';
import type { ManagedSession } from '../records/types.js';
import { spawned } from '../spawn/roots.js';
import { transcriptEdits } from './touched.js';

// The files a conversation of the project changed (contract/repo.ts
// RepoTouchedFiles): from git when it works in a worktree of its own (a
// delegation's or branch line's), else from its transcripts' edit tools.
// Only files under the project's roots that the view would open are named,
// each by the deepest root holding it.

export const MAX_TOUCHED_FILES = 500;

/** `session` is one of `projectId`'s: the caller checked. */
export async function sessionTouchedFiles(projectId: string, session: ManagedSession): Promise<RepoTouchedFiles> {
  const roots = (await projectRoots(projectId)).map((entry) => entry.path);

  const own = (await spawned()).find((entry) => entry.sessionId === session.id && !entry.removed && entry.workspace.baseCommit && roots.includes(entry.workspace.path));
  if (own) {
    const { rootReal } = await resolveProjectRoot(projectId, own.workspace.path);
    const paths = await readChangesSince(rootReal, own.workspace.baseCommit!);
    const files: RepoTouchedFile[] = [];
    for (const relative of paths) {
      if (!(await opens(rootReal, relative))) continue;
      files.push({ root: own.workspace.path, path: relative, lastAt: null, count: 1 });
    }
    return { source: 'git', files: files.slice(0, MAX_TOUCHED_FILES), missing: false, truncated: files.length > MAX_TOUCHED_FILES };
  }

  const read = await transcriptEdits(session);
  if (!read.supported) {
    return { source: 'unsupported', files: [], missing: false, truncated: false };
  }
  // Each root's realpath, deepest first: a file belongs to the innermost.
  const realRoots = (await Promise.all(roots.map(async (root) => ({ root, real: await realpath(root).catch(() => null) }))))
    .filter((entry): entry is { root: string; real: string } => entry.real !== null)
    .sort((a, b) => b.real.length - a.real.length);
  const byKey = new Map<string, RepoTouchedFile>();
  for (const edit of read.edits) {
    const real = await realpath(edit.file).catch(() => edit.file);
    const holder = realRoots.find((entry) => real === entry.real || real.startsWith(`${entry.real}/`))
      ?? realRoots.find((entry) => edit.file.startsWith(`${entry.root.replace(/\/$/, '')}/`));
    if (!holder) continue;
    const relative = real.startsWith(`${holder.real}/`) ? real.slice(holder.real.length + 1) : edit.file.slice(holder.root.replace(/\/$/, '').length + 1);
    const key = `${holder.root}\0${relative}`;
    const known = byKey.get(key);
    if (known) {
      known.count += 1;
      if (edit.at && (!known.lastAt || edit.at > known.lastAt)) known.lastAt = edit.at;
      continue;
    }
    if (!(await opens(holder.real, relative))) continue;
    byKey.set(key, { root: holder.root, path: relative, lastAt: edit.at, count: 1 });
  }
  // The latest changed first.
  const files = [...byKey.values()].sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '') || a.path.localeCompare(b.path));
  return { source: 'transcript', files: files.slice(0, MAX_TOUCHED_FILES), missing: read.missing, truncated: files.length > MAX_TOUCHED_FILES };
}

// Whether the view would open it: inside the fence (not out of the root,
// not denied, not sensitive).
async function opens(rootReal: string, relative: string): Promise<boolean> {
  try {
    await resolveInsideRoot(rootReal, relative);
    return true;
  } catch (error) {
    if (error instanceof FileGuardError) return false;
    throw error;
  }
}
