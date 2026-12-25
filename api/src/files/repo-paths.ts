import { realpath } from 'node:fs/promises';
import { resolveInsideRoot as resolveFenced, type FdLocator, type OpenHooks, type OpenOptions, type ResolvedPath } from '@maderaojen/fs-guard';
import { denied } from '../denied-paths/index.js';
import * as projectStore from '../project-store/index.js';
import { projectRoots } from './project-roots.js';
import { protectedFolders } from '../host-platform/protected-folders.js';
import { projectFolders } from '../contract/projectFolders.js';

// Where the project files and git view may look. Unlike the directory
// browser (fs-browser.ts), which lists folders anywhere, this one sends file
// contents and diffs over the network, so it is fenced:
// - only under one of the project's roots (project-roots.ts): its own
//   registered paths, its delegations' and branch lines' worktrees while
//   they exist, and its repos' other worktrees at the same subfolder;
// - never through `..`, an absolute path, a symlink pointing out, or into
//   any `.git` folder;
// - never at this backend's own secrets or the user's keys (denied-paths.ts),
//   even when a project path happens to contain them;
// - never at a file that likely holds secrets by its name or folder
//   (fs-guard isSensitivePath: .env, keys, credentials…), as asked for or as its
//   realpath — 'sensitive', which the routes answer path_sensitive.
// A path may name something that no longer exists (a deleted file, a
// rename's source, a file in an old commit): it is checked by its nearest
// existing ancestor instead.
// The fence is @maderaojen/fs-guard's (its FileGuardError: 'outside',
// 'forbidden', 'sensitive'); which roots and which denied folders are this
// app's, and so is RepoPathError, for the project and its roots.

export type RepoPathErrorCode = 'project_not_found' | 'root_unknown' | 'root_missing';

export class RepoPathError extends Error {
  constructor(public readonly code: RepoPathErrorCode, message: string) {
    super(message);
  }
}

/** The project and the realpath of one of its roots (project-roots.ts). */
export async function resolveProjectRoot(projectId: string, root: string): Promise<{ project: projectStore.Project; rootReal: string }> {
  const project = await projectStore.getProject(projectId);
  if (!project || project.deletedAt) throw new RepoPathError('project_not_found', 'project not found');
  if (!projectFolders(project).some((folder) => folder.path === root) && !(await projectRoots(projectId)).some((entry) => entry.path === root)) {
    throw new RepoPathError('root_unknown', 'not one of the project\'s paths');
  }
  // A root in a folder the system guards (macOS's 文件, 桌面…): its question
  // answered first, or PermissionPending, before reads that can't be stopped.
  await protectedFolders().ensure(root);
  try {
    return { project, rootReal: await realpath(root) };
  } catch {
    throw new RepoPathError('root_missing', `the folder is gone: ${root}`);
  }
}

/**
 * For tests only: fs-guard's hooks (lose the race on purpose: swap a folder
 * for a symlink between the check and the open) and a forced locator.
 */
export type OpenTestOptions = { hooks?: OpenHooks; locator?: FdLocator };

/**
 * What every read of a client's path passes to fs-guard's *InsideRoot
 * (openFileInsideRoot, readFileInsideRoot, statInsideRoot,
 * listDirectoryInsideRoot): the fence above, then the opened file verified
 * to be the one it passed. Throws FileGuardError: the fence's codes,
 * 'outside' also when the path changed in between.
 */
export function openOptions(test?: OpenTestOptions): OpenOptions {
  return { denied, ...test };
}

/**
 * `relative` (a path under the root, from a client) checked against the
 * fence above. Answers it absolute and normalised; throws FileGuardError
 * 'outside', 'forbidden' or 'sensitive'. A check only: to read what it
 * names, use the *InsideRoot functions with openOptions().
 */
export function resolveInsideRoot(rootReal: string, relative: string): Promise<ResolvedPath> {
  return resolveFenced(rootReal, relative, { denied });
}
