import type { FolderMoveResult } from './folderMove.js';

// Projects, as the API sends them.

/**
 * The inbox: the sessions in no project. Always exists, isn't in
 * GET /projects, and can't be renamed or deleted; a route taking a project's
 * id takes it too. It has no name here: the app names it in its
 * own language by this id.
 */
export const INBOX_PROJECT_ID = 'inbox';

/**
 * A project's folders before roots (docs/plans/project-roots.md B1): the
 * root as the primary one first, then the related folders. Still sent for
 * apps made before `root` and `links`; read those instead.
 */
export type ProjectPath = { path: string; primary: boolean; addedAt: string };

/** A related folder: another folder the project's work also changes. */
export type RelatedFolder = { path: string; addedAt: string };

/**
 * Why a project's root asks to be confirmed (「根目錄需要確認」): it has
 * none (a project from before roots that had no folder), another project
 * made earlier has the same root (`root_shared`, that project's id and
 * name), or it directly holds several git repos (`contains_repos`, how
 * many; contract/folderCheck.ts, capability project_roots) and the user
 * didn't keep it (POST /projects/:id/root `{ keep: true }`).
 */
export type ProjectRootCheck =
  | { code: 'root_missing' }
  | { code: 'root_shared'; params: { projectId: string; name: string } }
  | { code: 'contains_repos'; params: { count: number } };

export type ProjectDto = {
  id: string;
  name: string;
  createdAt: string;
  deletedAt: string | null;
  /** Exactly one folder; null only for a project from before roots that had none. Absent from hosts before roots: the app's api/projects.ts fills it from `paths`. */
  root: string | null;
  /** The related folders, as added. */
  links: RelatedFolder[];
  /** Only when the root asks to be confirmed. */
  rootCheck?: ProjectRootCheck;
  /** @deprecated The folders as hosts before roots kept them, for apps before roots: read `root` and `links`. */
  paths?: ProjectPath[];
};

/**
 * A new project's root (POST /projects, capability project_roots): a
 * folder that is there (`existing`), or one made now, `folder` in
 * `parent`, with `git init` when `git` (`new`, capability
 * project_create_folder). The host checks it with contract/folderCheck.ts
 * (purpose `root`) whatever the app showed: another project's root is
 * project_root_taken.
 */
export type ProjectRootChoice =
  | { kind: 'existing'; path: string }
  | { kind: 'new'; parent: string; folder: string; git: boolean };

/** POST /projects. Without `root` (apps before roots) a project with none is made. */
export type CreateProjectRequest = { name: string; root?: ProjectRootChoice };

/**
 * POST /projects's answer: the project and, for a new folder, what was
 * made — its path, and whether git init ran (`initialized`), wasn't asked
 * for (`skipped`) or failed (`failed`: the folder and the project are
 * made all the same).
 */
export type CreateProjectResponse = ProjectDto & { created?: { path: string; git: 'initialized' | 'skipped' | 'failed' } };

/**
 * PATCH /projects/:id: its name, its root folder's name, or both
 * (`folderName`, capability project_roots: the folder is renamed in its
 * parent and every place that remembers it updated, its sessions and
 * their CLI conversations too — the core's relocation, ADR 0102). The
 * folder goes first; only when it moved is the name changed. Refused as a
 * folder move is (contract/folderMove.ts FolderMoveRefusal: folder_move_busy
 * lists the sessions still running there).
 */
export type UpdateProjectRequest = { name?: string; folderName?: string };

/**
 * POST /projects/:id/root (capability project_roots, 「確認根目錄」):
 * `path` becomes the root — checked by contract/folderCheck.ts (purpose
 * `fixroot`: project_root_same, project_root_taken), and the project's
 * sessions whose folder was the old root, with their CLI conversations,
 * move to it (a `reroot`; Claude's memory stays with the old folder);
 * folder_move_busy while one of those still runs. `keep`: the root stays
 * and isn't asked about again (rootCheck) while it is the root.
 */
export type SetProjectRootRequest = { path: string } | { keep: true };

/** PATCH /projects/:id and POST /projects/:id/root's answer: the project and, when folders were moved, the relocation's result. */
export type ProjectRelocatedResponse = ProjectDto & { relocation?: FolderMoveResult };

/** POST /projects/:id/links and /links/remove (capability project_roots): a related folder by its path. */
export type ProjectLinkRequest = { path: string };

/**
 * What two project names are compared by: the same key, the same project
 * (a new session's 「新專案」 joins one already named so, the host's
 * resolveOrCreateProjectByName and the app's draft both). Spaces around
 * it and letter case don't count.
 */
export function projectNameKey(name: string): string {
  return name.trim().toLowerCase();
}

