import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { ErrorCode } from '../contract/errors.js';
import { checkFolder, type FolderCheck, type FolderCheckNote } from '../contract/folderCheck.js';
import { hostFolderNameProblem } from '../contract/hostFiles.js';
import type { CreateProjectResponse, ProjectRootChoice } from '../contract/projects.js';
import { CreateFolderError, createFolder } from '../files/create-folder.js';
import { initRepo } from '../git/init.js';
import { t, type MessageKey } from '../i18n/index.js';
import * as projectStore from '../project-store/index.js';
import { folderFacts, rootOwnerOf } from './folderFacts.js';

// A project's root and related folders as written (docs/plans/project-roots.md
// B2, B6): a new project with its root (a folder that is there, or one made
// now with git init), a related folder added or taken out. Every write is
// checked with contract/folderCheck.ts on the facts the host reads now
// (folderFacts.ts) whatever the app showed: the host's answer counts. The
// writes run one at a time, so two can't both take the same folder as root.
// Free of Express: routes/projects.ts answers with what these return or
// throw (ProjectWriteError).

/** A write refused: the HTTP status, the error code (contract/errors.ts), its text and params. */
export class ProjectWriteError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, readonly code: ErrorCode, message: string, readonly params?: Record<string, string>) {
    super(message);
  }
}

/** What a checkFolder note that refuses is as an API error. */
const REFUSALS: Partial<Record<FolderCheckNote['code'], { code: ErrorCode; text: MessageKey }>> = {
  root_taken: { code: 'project_root_taken', text: 'projects.error.rootTaken' },
  root_is_current: { code: 'project_root_same', text: 'projects.error.rootSame' },
  link_is_root: { code: 'project_link_is_root', text: 'projects.error.linkIsRoot' },
  link_exists: { code: 'project_link_exists', text: 'projects.error.linkExists' },
};

/** Throws the refusal when the check doesn't let the folder be used; warnings were the app's to show. */
export function refuseUnlessOk(check: FolderCheck): void {
  if (check.ok) return;
  const note = check.notes[0];
  const refusal = note && REFUSALS[note.code];
  if (!note || !refusal) throw new ProjectWriteError(409, 'invalid_request', 'folder refused');
  const params = 'params' in note ? Object.fromEntries(Object.entries(note.params).map(([key, value]) => [key, String(value)])) : undefined;
  throw new ProjectWriteError(409, refusal.code, t(refusal.text, params ?? {}), params);
}

export const notFound = () => new ProjectWriteError(404, 'not_found', 'not found');
/** The store's answer, or not_found when the project went in between. */
export const found = (project: projectStore.Project | undefined): projectStore.Project => {
  if (!project) throw notFound();
  return project;
};
export const noFolder = (at: string) => new ProjectWriteError(400, 'folder_not_found', t('projects.error.folderNotFound', { path: at }), { path: at });

export async function isDirectory(at: string): Promise<boolean> {
  return stat(at).then((info) => info.isDirectory(), () => false);
}

let queue: Promise<unknown> = Promise.resolve();
/** One project write at a time (folder checks see the one before). */
export function serially<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

/** A live project that keeps folders (not the inbox), or not_found. */
export async function folderProject(id: string): Promise<projectStore.Project> {
  if (id === projectStore.INBOX_PROJECT_ID) throw notFound();
  return found(await projectStore.getProject(id));
}

/** CreateFolderError as the API says it. */
function folderRefusal(error: unknown, parent: string): unknown {
  if (!(error instanceof CreateFolderError)) return error;
  const at = error.asked;
  if (error.code === 'path_not_found' || error.code === 'path_not_a_directory') return noFolder(parent);
  if (error.code === 'path_exists') return new ProjectWriteError(409, 'path_exists', t('projects.error.folderExists', { path: at }), { path: at });
  if (error.code === 'path_sensitive') return new ProjectWriteError(403, 'path_sensitive', t('projects.error.folderForbidden', { path: at }));
  return new ProjectWriteError(403, 'path_forbidden', t('projects.error.folderForbidden', { path: at }), { reason: error.reason ?? 'denied' });
}

/** Makes the new root folder (and its repository when asked); what was made. */
async function makeRoot(root: Extract<ProjectRootChoice, { kind: 'new' }>, all: readonly projectStore.Project[]): Promise<NonNullable<CreateProjectResponse['created']>> {
  const name = root.folder.trim();
  if (hostFolderNameProblem(name)) throw new ProjectWriteError(400, 'invalid_request', t('projects.error.folderName'));
  const parent = path.resolve(root.parent);
  const target = path.join(parent, name);
  // A folder not there yet can still be the root a project keeps (one moved away): not taken twice.
  refuseUnlessOk(checkFolder('root', { path: target, repoTop: null, childRepos: null, rootOwner: rootOwnerOf(all, target) }));
  let made: { path: string };
  try {
    made = await createFolder(parent, name);
  } catch (error) {
    throw folderRefusal(error, parent);
  }
  if (!root.git) return { path: made.path, git: 'skipped' };
  try {
    await initRepo(made.path);
    return { path: made.path, git: 'initialized' };
  } catch (error) {
    // The folder is there and stays (something may be in it already); the project is made all the same.
    console.error('[projects] project_git_init_failed', (error as { kind?: string }).kind ?? 'failed');
    return { path: made.path, git: 'failed' };
  }
}

/** POST /projects: a new project, with its root when one is given (none: an app before roots). */
export function createProjectWithRoot(name: string, root?: ProjectRootChoice): Promise<{ project: projectStore.Project; created?: CreateProjectResponse['created'] }> {
  return serially(async () => {
    if (!root) return { project: await projectStore.createProject(name) };
    const all = await projectStore.listProjects();
    if (root.kind === 'existing') {
      const at = path.resolve(root.path);
      if (!(await isDirectory(at))) throw noFolder(at);
      refuseUnlessOk(checkFolder('root', await folderFacts(at, all)));
      return { project: await projectStore.createProject(name, at) };
    }
    const created = await makeRoot(root, all);
    return { project: await projectStore.createProject(name, created.path), created };
  });
}

/** POST /projects/:id/links: a related folder added (again: a fresh addedAt). */
export function addProjectLink(id: string, folder: string): Promise<projectStore.Project> {
  return serially(async () => {
    const project = await folderProject(id);
    const at = path.resolve(folder);
    if (!(await isDirectory(at))) throw noFolder(at);
    const facts = await folderFacts(at, await projectStore.listProjects());
    refuseUnlessOk(checkFolder('link', facts, { projectId: project.id, name: project.name, root: project.root, links: project.links }));
    return found(await projectStore.addLink(id, at));
  });
}

/** POST /projects/:id/links/remove: a related folder taken out (not its root; one it doesn't have: as it was). */
export function removeProjectLink(id: string, folder: string): Promise<projectStore.Project> {
  return serially(async () => {
    const project = await folderProject(id);
    const at = path.resolve(folder);
    if (project.root === at) throw new ProjectWriteError(409, 'project_link_is_root', t('projects.error.linkIsRoot'));
    if (!project.links.some((link) => link.path === at)) return project;
    return found(await projectStore.removeLink(id, at));
  });
}
