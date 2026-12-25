import { realpath } from 'node:fs/promises';
import * as projectStore from '../project-store/index.js';
import * as registry from '../registry/index.js';
import { spawnRoots } from '../spawn/roots.js';
import { allowedRoots } from './session-files.js';
import { projectFolders } from '../contract/projectFolders.js';

// Where reads stay when they keep to the projects (ModuleHost
// files.scopeRoots; the host-files module with 允許查看專案以外的檔案 off): what the older endpoints read —
// every project's paths (not deleted ones), their delegations' and branch
// lines' worktrees, and every live session's allowed folders (its cwd, its
// own worktree, the repo's other worktrees; session-files.ts allowedRoots).
// As realpaths, each once. A session's take `git worktree list`: the
// caller keeps the answer a few seconds.

export async function readScopeRoots(): Promise<string[]> {
  const roots: string[] = [];
  for (const project of await projectStore.listProjects()) {
    if (project.deletedAt) continue;
    roots.push(...projectFolders(project).map((folder) => folder.path));
    roots.push(...(await spawnRoots(project.id)).map((entry) => entry.path));
  }
  for (const session of await registry.listSessions()) {
    if (session.status === 'dead') continue;
    roots.push(...(await allowedRoots(session)).map((root) => root.real));
  }
  const reals = await Promise.all([...new Set(roots)].map((root) => realpath(root).catch(() => null)));
  return [...new Set(reals.filter((root): root is string => root !== null))];
}
