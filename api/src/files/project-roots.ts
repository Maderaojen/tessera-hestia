import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { closestFolder, isInFolder, projectFolders } from '../contract/projectFolders.js';
import * as projectStore from '../project-store/index.js';
import { repoInfo, type RepoInfo } from '../git/repo-reader.js';
import { listWorktrees, type WorktreeEntry } from '../git/worktree.js';
import { STAMPED_MAX_AGE_MS } from '../git/kept-answers.js';
import { gitDirsOf, placeStamp, worktreesStamp } from '../git/stamps.js';
import { spawnRoots } from '../spawn/roots.js';
import { isDeniedPath } from '../denied-paths/index.js';

// The one list of where a project's files and git may be read (ADR 0061):
// - the project's own folders, its root and related folders (the user chose them);
// - its delegations' and branch lines' worktrees while they exist
//   (spawn/roots.ts);
// - every other worktree of the repo a path is in, at the same subfolder:
//   another checkout of the folder the user chose. Found by git alone
//   (`git worktree list`), wherever it was made: Claude Code's
//   .claude/worktrees/, Codex's beside the repo, Hestia's <repo>-worktrees/.
// A folder gone, prunable, bare or denied (denied-paths.ts) isn't one.
// resolveProjectRoot (repo-paths.ts), the git routes and a session's
// projectRoot (sync/workspace.ts) all ask here, so the fence is one rule.

export type ProjectRoot = {
  path: string;
  kind: 'path' | 'delegation' | 'fork' | 'worktree';
  primary: boolean;
  spawn: { kind: 'delegation' | 'fork'; id: string; title: string; branch: string | null } | null;
  // Set on another worktree of a path's repo: what git lists for it (`top`
  // its top folder, `prefix` the root's place in it, 'sub/dir/' or ''), and
  // the project path it is the same folder of.
  worktree: { branch: string | null; head: string | null; detached: boolean; top: string; prefix: string; of: string } | null;
};

// A repo's worktrees and a path's place in its repo are read again after
// this long: the fence is asked on every git request, git isn't run for each.
// Where git's own files can tell nothing changed (stamps.ts: the `.git` a
// path is found from; the repo's worktrees folder and each worktree's
// HEAD), they are kept until those change instead: every session's header
// asks here every few seconds (Q-T1003).
export const WORKTREE_LIST_TTL_MS = 10_000;

type Cached<T> = { at: number; stamp: string | null; keepMs: number; value: Promise<T> };
const infoCache = new Map<string, Cached<RepoInfo | null>>();
const listCache = new Map<string, Cached<WorktreeEntry[]>>();

function cached<T>(table: Map<string, Cached<T>>, key: string, read: () => Promise<T>, fallback: T, now: number, stamp: string | null = null): Promise<T> {
  const hit = table.get(key);
  if (hit && hit.stamp === stamp && now - hit.at < hit.keepMs) return hit.value;
  // Unstamped, or a read that failed: kept for the short time only.
  const entry: Cached<T> = { at: now, stamp, keepMs: stamp === null ? WORKTREE_LIST_TTL_MS : STAMPED_MAX_AGE_MS, value: Promise.resolve(fallback) };
  entry.value = read().catch(() => { entry.keepMs = WORKTREE_LIST_TTL_MS; return fallback; });
  table.set(key, entry);
  return entry.value;
}

const real = (target: string) => realpath(target).catch(() => null);

/** The other worktrees of the repo `projectPath` is in, at its subfolder; none when it isn't in one. */
async function worktreeRootsOf(projectPath: string, now: number): Promise<ProjectRoot[]> {
  const info = await cached(infoCache, projectPath, () => repoInfo(projectPath), null, now, await placeStamp(projectPath));
  if (!info) return [];
  const dirs = await gitDirsOf(info.toplevel);
  const listed = await cached(listCache, info.toplevel, () => listWorktrees(info.toplevel), [], now, dirs && await worktreesStamp(dirs));
  const own = await real(info.toplevel);
  const found: ProjectRoot[] = [];
  for (const entry of listed) {
    if (entry.bare || entry.prunable) continue;
    const top = await real(entry.path);
    if (!top || top === own) continue;
    const at = info.prefix ? path.join(entry.path, info.prefix).replace(/\/+$/, '') : entry.path;
    if (isDeniedPath(at) || !(await real(at))) continue;
    found.push({ path: at, kind: 'worktree', primary: false, spawn: null, worktree: { branch: entry.branch, head: entry.head, detached: entry.detached, top: entry.path, prefix: info.prefix, of: projectPath } });
  }
  return found;
}

/** Every root the project may be read under: its paths, its spawns' worktrees, then its repos' other worktrees. */
export async function projectRoots(projectId: string, now: number = Date.now()): Promise<ProjectRoot[]> {
  const project = await projectStore.getProject(projectId);
  if (!project || project.deletedAt) return [];
  const folders = projectFolders(project);
  const roots: ProjectRoot[] = folders.map((folder) => ({ path: folder.path, kind: 'path', primary: folder.root, spawn: null, worktree: null }));
  const seen = new Set(roots.map((entry) => entry.path));
  for (const { path: at, ...spawn } of await spawnRoots(projectId)) {
    if (seen.has(at)) continue;
    seen.add(at);
    roots.push({ path: at, kind: spawn.kind, primary: false, spawn, worktree: null });
  }
  // The root first, so a worktree reached from two folders is the root's.
  for (const entry of folders) {
    for (const root of await worktreeRootsOf(entry.path, now)) {
      if (seen.has(root.path)) continue;
      seen.add(root.path);
      roots.push(root);
    }
  }
  return roots;
}

/**
 * The root a CLI working in `dir` is read under: the deepest root holding
 * it; else, `dir` in the same checkout as a root but outside it (another
 * subfolder of the repo), that checkout's root, the primary path's first.
 * null when it is in none.
 */
export async function projectRootFor(roots: readonly ProjectRoot[], dir: string, checkout: string | null): Promise<string | null> {
  const at = (await real(dir)) ?? path.resolve(dir);
  const located = await Promise.all(roots.map(async (root) => ({ root, real: await real(root.path) })));
  const reals = located.flatMap((entry) => (entry.real ? [entry.real] : []));
  const deepest = closestFolder(reals, at);
  if (deepest !== null) return located.find((entry) => entry.real === deepest)!.root.path;
  if (!checkout) return null;
  const top = (await real(checkout)) ?? path.resolve(checkout);
  const inCheckout = located.filter((entry) => entry.real && isInFolder(entry.real, top));
  const pick = inCheckout.find((entry) => entry.root.primary) ?? inCheckout[0];
  return pick?.root.path ?? null;
}

/** `folder`, resolved, when it is one of the project's (a path of it or a worktree of its repos); null otherwise. */
export async function folderInProject(projectId: string, folder: string): Promise<string | null> {
  const at = await realpath(folder).catch(() => null);
  if (!at) return null;
  return (await projectRootFor(await projectRoots(projectId), at, null)) ? at : null;
}

export function __resetProjectRootsForTests(): void {
  infoCache.clear();
  listCache.clear();
}
