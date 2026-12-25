import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { foldPath, isSensitivePath } from '@maderaojen/fs-guard';
import { deniedTier as deniedTierOnHost, type DeniedTier } from '../denied-paths/index.js';

// A new, empty folder on this host: the one way Hestia makes one, for a new
// project's root (POST /projects, docs/plans/project-roots.md B6) and the
// host-files module's 新增資料夾 (extensions/host-files/reader.ts, which
// checks its own gate first: guarded folders, unlock grants, its scope).
// - never in a folder never read (denied-paths/index.ts, by the path as
//   asked and by its realpath), nor where secrets likely are, nor named
//   like such a place (a `.ssh` in the home);
// - one level: `name` in `parent`, which must be there already (mkdir,
//   never recursive);
// - made, then looked at again: when a folder above was swapped for a
//   symlink in between, so it landed elsewhere, it is taken back.

export type CreateFolderRefusal = 'path_not_found' | 'path_not_a_directory' | 'path_forbidden' | 'path_sensitive' | 'path_exists';

/** Why a folder wasn't made. `reason` for path_forbidden: denied (with its tier), os_denied, changed. */
export class CreateFolderError extends Error {
  constructor(
    readonly code: CreateFolderRefusal,
    readonly asked: string,
    readonly reason: 'denied' | 'os_denied' | 'changed' | null = null,
    readonly tier: DeniedTier | null = null,
  ) {
    super(`${code}${reason ? ` (${reason})` : ''}: ${asked}`);
  }
}

export type CreateFolderDeps = { deniedTier(target: string, real?: string): Promise<DeniedTier | null> };

const onThisHost: CreateFolderDeps = { deniedTier: deniedTierOnHost };

/** A file system error as the refusal it is; anything else is thrown as it was. */
function refusalOf(error: unknown, asked: string): unknown {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG') return new CreateFolderError('path_not_found', asked);
  if (code === 'EACCES' || code === 'EPERM') return new CreateFolderError('path_forbidden', asked, 'os_denied');
  if (code === 'ELOOP') return new CreateFolderError('path_forbidden', asked, 'changed');
  return error;
}

/**
 * Makes folder `name` (one path segment, checked by the caller with
 * contract hostFolderNameProblem) in `parent` (absolute). Answers the new
 * folder's path as asked and its realpath.
 */
export async function createFolder(parent: string, name: string, deps: CreateFolderDeps = onThisHost): Promise<{ path: string; real: string }> {
  const parentTier = await deps.deniedTier(parent);
  if (parentTier) throw new CreateFolderError('path_forbidden', parent, 'denied', parentTier);
  let real: string;
  try {
    real = await realpath(parent);
    if (!(await lstat(real)).isDirectory()) throw new CreateFolderError('path_not_a_directory', parent);
  } catch (error) {
    throw error instanceof CreateFolderError ? error : refusalOf(error, parent);
  }
  const realTier = await deps.deniedTier(parent, real);
  if (realTier) throw new CreateFolderError('path_forbidden', parent, 'denied', realTier);
  if (isSensitivePath(parent) || isSensitivePath(real)) throw new CreateFolderError('path_sensitive', parent);
  const asked = parent === '/' ? `/${name}` : `${parent}/${name}`;
  const made = path.join(real, name);
  const tier = (await deps.deniedTier(asked)) ?? (await deps.deniedTier(asked, made));
  if (tier) throw new CreateFolderError('path_forbidden', asked, 'denied', tier);
  if (isSensitivePath(asked) || isSensitivePath(made)) throw new CreateFolderError('path_sensitive', asked);
  try {
    await mkdir(made);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') throw new CreateFolderError('path_exists', asked);
    throw refusalOf(error, parent);
  }
  // Still where it was checked (a folder above swapped for a symlink in between): else taken back.
  let again: string | null = null;
  try {
    again = await realpath(made);
  } catch { /* gone already */ }
  if (!again || foldPath(path.dirname(again)) !== foldPath(real)) {
    if (again) await rmdir(again).catch(() => {});
    throw new CreateFolderError('path_forbidden', asked, 'changed');
  }
  return { path: asked, real: again };
}
