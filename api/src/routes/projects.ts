import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Router, type Response } from 'express';
import { z } from 'zod';
import * as projectStore from '../project-store/index.js';
import * as registry from '../registry/index.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import type { CreateProjectResponse, ProjectDto, ProjectRelocatedResponse } from '../contract/projects.js';
import { projectDtos } from '../projects/dto.js';
import { createProjectRelocate, ProjectMoveRefused } from '../projects/relocate.js';
import { folderMover, relocation, sessionsBusyWhere } from '../relocation/wiring.js';
import { addProjectLink, createProjectWithRoot, ProjectWriteError, removeProjectLink } from '../projects/writes.js';

export const projectsRouter = Router();

// A project's root renamed or changed, through the host's relocation (projects/relocate.ts).
const { renameRootFolder, rerootProjectTo, keepProjectRoot } = createProjectRelocate({ mover: folderMover, relocation, busy: sessionsBusyWhere });

/** One project as sent, judged against every live one (its rootCheck). */
async function sent(project: projectStore.Project): Promise<ProjectDto> {
  return (await projectDtos([project], await projectStore.listProjects()))[0]!;
}

/** A refused project write as the API says it; anything else goes on to the app's error handler. */
function refused(res: Response, error: unknown): void {
  if (error instanceof ProjectMoveRefused) {
    // A folder move's refusal (contract/folderMove.ts FolderMoveRefusal), `error` the same text for PWAs before error codes.
    res.status(error.outcome.status).json({ ...error.outcome.refusal, error: error.outcome.refusal.message });
    return;
  }
  if (!(error instanceof ProjectWriteError)) throw error;
  sendError(res, error.status, error.code, error.message, error.params);
}

projectsRouter.get('/', async (_req, res) => {
  const all = await projectStore.listProjects();
  res.json({ projects: await projectDtos(all) });
});

const absolute = z.string().min(1).refine((value) => path.isAbsolute(value), 'an absolute path');
const createSchema = z.object({
  name: z.string().trim().min(1),
  root: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('existing'), path: absolute }),
    z.object({ kind: z.literal('new'), parent: absolute, folder: z.string(), git: z.boolean() }),
  ]).optional(),
});

// The project with its root (capability project_roots; a new folder:
// project_create_folder); without one, as apps before roots make it.
projectsRouter.post('/', async (req, res) => {
  const parsed = parseRequest(res, createSchema, req.body);
  if (!parsed) return;
  try {
    const { project, created } = await createProjectWithRoot(parsed.name, parsed.root);
    res.status(201).json({ ...(await sent(project)), ...(created ? { created } : {}) } satisfies CreateProjectResponse);
  } catch (error) {
    refused(res, error);
  }
});

const renameSchema = z.object({ name: z.string().trim().min(1).optional(), folderName: z.string().min(1).optional() })
  .refine((body) => body.name !== undefined || body.folderName !== undefined, 'name or folderName');

// Its name, its root folder's name (capability project_roots), or both:
// the folder first, the name only once it moved.
projectsRouter.patch('/:id', async (req, res) => {
  if (req.params.id === projectStore.INBOX_PROJECT_ID) {
    sendError(res, 409, 'inbox_rename_forbidden', 'the inbox can\'t be renamed');
    return;
  }
  const parsed = parseRequest(res, renameSchema, req.body);
  if (!parsed) return;
  const id = req.params.id as string;
  try {
    const relocation = parsed.folderName !== undefined ? await renameRootFolder(id, parsed.folderName) : null;
    const updated = parsed.name !== undefined ? await projectStore.renameProject(id, parsed.name) : await projectStore.getProject(id);
    if (!updated) {
      sendError(res, 404, 'not_found', 'not found');
      return;
    }
    res.json({ ...(await sent(updated)), ...(relocation ? { relocation } : {}) } satisfies ProjectRelocatedResponse);
  } catch (error) {
    refused(res, error);
  }
});

const rootSchema = z.union([z.object({ path: absolute }), z.object({ keep: z.literal(true) })]);

// 「確認根目錄」 (capability project_roots): another folder as its root,
// its sessions at the old one moved along; or the root kept as it is.
projectsRouter.post('/:id/root', async (req, res) => {
  const parsed = parseRequest(res, rootSchema, req.body);
  if (!parsed) return;
  const id = req.params.id as string;
  try {
    if ('keep' in parsed) {
      res.json(await sent(await keepProjectRoot(id)));
      return;
    }
    const { project, relocation } = await rerootProjectTo(id, parsed.path);
    res.json({ ...(await sent(project)), ...(relocation ? { relocation } : {}) } satisfies ProjectRelocatedResponse);
  } catch (error) {
    refused(res, error);
  }
});

projectsRouter.delete('/:id', async (req, res) => {
  const id = req.params.id as string;
  if (id === projectStore.INBOX_PROJECT_ID) {
    sendError(res, 409, 'inbox_delete_forbidden', 'the inbox can\'t be deleted');
    return;
  }
  const project = await projectStore.getProject(id);
  if (!project) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  // Judged via registry.listSessions() + filter, not a count project-store
  // maintains itself — project-store doesn't know sessions exist at all,
  // keeping the module boundary clean.
  const sessions = await registry.listSessions();
  const stillHasSessions = sessions.some((s) => s.projectId === id); // dead sessions count too
  if (stillHasSessions) {
    sendError(res, 409, 'project_has_sessions', 'project still has sessions');
    return;
  }
  await projectStore.softDeleteProject(id);
  res.status(204).end();
});

const pathSchema = z.object({ path: z.string().min(1) });
const linkSchema = z.object({ path: absolute });

// A related folder added (capability project_roots); taken out with
// /links/remove (added again later: a new one), never the root.
projectsRouter.post('/:id/links', async (req, res) => {
  const parsed = parseRequest(res, linkSchema, req.body);
  if (!parsed) return;
  try {
    res.json(await sent(await addProjectLink(req.params.id as string, parsed.path)));
  } catch (error) {
    refused(res, error);
  }
});

projectsRouter.post('/:id/links/remove', async (req, res) => {
  const parsed = parseRequest(res, linkSchema, req.body);
  if (!parsed) return;
  try {
    res.json(await sent(await removeProjectLink(req.params.id as string, parsed.path)));
  } catch (error) {
    refused(res, error);
  }
});

// For apps before roots (docs/plans/project-roots.md B2): adds a folder,
// the root when the project has none, else a related one (they're also
// learnt from the tmux opened in the project). It has to exist on this host.
projectsRouter.post('/:id/paths', async (req, res) => {
  const parsed = parseRequest(res, pathSchema, req.body);
  if (!parsed) return;
  if (req.params.id === projectStore.INBOX_PROJECT_ID) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  const directory = path.resolve(parsed.path);
  const isDirectory = await stat(directory).then((info) => info.isDirectory(), () => false);
  if (!isDirectory) {
    sendError(res, 400, 'folder_not_found', 'no such folder');
    return;
  }
  const updated = await projectStore.addProjectPath(req.params.id as string, directory);
  if (!updated) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  res.json(await sent(updated));
});

// For apps before roots: makes one of the project's folders its root.
projectsRouter.post('/:id/paths/primary', async (req, res) => {
  const parsed = parseRequest(res, pathSchema, req.body);
  if (!parsed) return;
  const updated = await projectStore.setPrimaryProjectPath(req.params.id as string, parsed.path);
  if (!updated) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  res.json(await sent(updated));
});

// For apps before roots: forgets a folder (the root: the earliest related
// folder becomes it); tmux sessions already opened there are left alone.
projectsRouter.post('/:id/paths/remove', async (req, res) => {
  const parsed = parseRequest(res, pathSchema, req.body);
  if (!parsed) return;
  const updated = await projectStore.removeProjectPath(req.params.id as string, parsed.path);
  if (!updated) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  res.json(await sent(updated));
});
