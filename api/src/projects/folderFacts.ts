import path from 'node:path';
import type { FolderFacts } from '../contract/folderCheck.js';
import { childRepoCount, gitDiskOnDisk, repoTopOf, type GitDisk } from '../files/repo-facts.js';
import { protectedFolders } from '../host-platform/protected-folders.js';
import type { Project } from '../project-store/index.js';

// The facts contract/folderCheck.ts judges a folder on, gathered by the host
// (docs/plans/project-roots.md B3): the only place the backend reads them.
// The app judges on a listing's marks; the host judges again on these
// before every write (projects/write-checks.ts) and for each project's
// rootCheck (projects/dto.ts): what the host finds is what counts.
// - the folder's git facts through files/repo-facts.ts, the marks' own
//   reading of `.git` (never git); a folder the system guards isn't looked
//   into (a stat there may ask someone at the machine): nothing said then;
// - whose root it is from the projects handed in.
// Paths are compared as the projects keep them (written plainly, no
// realpath): a project's root is the path it was given.

export type FolderFactsDeps = { disk: GitDisk; guarded(target: string): boolean };

const onThisHost: FolderFactsDeps = { disk: gitDiskOnDisk, guarded: (target) => protectedFolders().folderOf(target) !== null };

/** The project whose root `folder` is (a live one), as checkFolder names it. */
export function rootOwnerOf(projects: readonly Pick<Project, 'id' | 'name' | 'root' | 'deletedAt'>[], folder: string): FolderFacts['rootOwner'] {
  const owner = projects.find((project) => !project.deletedAt && project.root === folder);
  return owner ? { id: owner.id, name: owner.name } : null;
}

type GitFacts = Pick<FolderFacts, 'repoTop' | 'childRepos'>;

/** `folder`'s git facts, read now. */
async function gitFacts(at: string, deps: FolderFactsDeps): Promise<GitFacts> {
  const [repoTop, childRepos] = await Promise.all([
    repoTopOf(deps.disk, at, deps.guarded).catch(() => null),
    deps.guarded(at) ? Promise.resolve(null) : childRepoCount(deps.disk, at, deps.guarded).catch(() => null),
  ]);
  return { repoTop, childRepos };
}

/** What checkFolder needs of `folder` now: read for a write, never kept. */
export async function folderFacts(folder: string, projects: readonly Pick<Project, 'id' | 'name' | 'root' | 'deletedAt'>[], deps: FolderFactsDeps = onThisHost): Promise<FolderFacts> {
  const at = path.resolve(folder);
  return { path: at, ...(await gitFacts(at, deps)), rootOwner: rootOwnerOf(projects, at) };
}

/** How long a root's git facts are kept for the project list (GET /projects is asked often; a write reads them anew). */
export const ROOT_FACTS_TTL_MS = 10_000;
const recent = new Map<string, { at: number; value: Promise<GitFacts> }>();

/** A project root's facts for its rootCheck (no owner: projects/dto.ts says a shared root itself), kept ROOT_FACTS_TTL_MS. */
export function rootFacts(root: string, now = Date.now(), deps: FolderFactsDeps = onThisHost): Promise<FolderFacts> {
  const at = path.resolve(root);
  let hit = recent.get(at);
  if (!hit || now - hit.at >= ROOT_FACTS_TTL_MS) {
    hit = { at: now, value: gitFacts(at, deps) };
    recent.set(at, hit);
  }
  return hit.value.then((facts) => ({ path: at, ...facts, rootOwner: null }));
}

export function __resetRootFactsForTests(): void {
  recent.clear();
}
