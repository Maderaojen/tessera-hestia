import path from 'node:path';
import { checkFolder } from '../contract/folderCheck.js';
import type { FolderMoveBusySession, FolderMoveResult } from '../contract/folderMove.js';
import { hostFolderNameProblem } from '../contract/hostFiles.js';
import { t } from '../i18n/index.js';
import * as projectStore from '../project-store/index.js';
import { listAllSessions } from '../registry/index.js';
import type { Relocation } from '../relocation/index.js';
import { refused, type FolderMover, type MoveRefused } from '../relocation/mover.js';
import type { ManagedSession } from '../records/types.js';
import { segmentRuntime } from '../runtimes/resolve.js';
import { folderFacts } from './folderFacts.js';
import { ProjectWriteError, folderProject, found, isDirectory, noFolder, refuseUnlessOk, serially } from './writes.js';

// A project's root changed (docs/plans/project-roots.md B2, B4), both
// through the core's relocation (ADR 0102) so its sessions and their CLI
// conversations come along and can be continued:
// - its root folder renamed (PATCH /projects/:id `folderName`): the folder
//   itself moves, a `move` — checked, renamed and every owner updated by
//   relocation/mover.ts, exactly as the folder-move module moves one;
// - another folder taken as its root (「確認根目錄」, POST
//   /projects/:id/root): no folder moves, a `reroot` — only this project's
//   sessions whose folder was the old root move to the new one, with their
//   conversations (not the old folder's memory, which may be another
//   project's); sessions elsewhere stay where they are (outside the root
//   now, still the project's);
// - the root kept as it is (「維持目前的根目錄」): rootKept, nothing moves.
// A session still running where things move refuses it (folder_move_busy,
// listing them, so the app can offer to end them and try again). The
// host's relocation is handed in (routes/projects.ts, from relocation/wiring.ts).

export type ProjectRelocateDeps = {
  mover: Pick<FolderMover, 'move'>;
  relocation: Pick<Relocation, 'run'>;
  /** The sessions still running, of those `which` picks (relocation/wiring.ts sessionsBusyWhere). */
  busy(which: (session: ManagedSession) => boolean): Promise<FolderMoveBusySession[]>;
};

/** A move or reroot refused before anything was written: Hestia's error body and its status (relocation/mover.ts). */
export class ProjectMoveRefused extends Error {
  constructor(readonly outcome: MoveRefused) {
    super(outcome.refusal.message);
  }
}

export function createProjectRelocate(deps: ProjectRelocateDeps) {
  /** PATCH /projects/:id `folderName`: the root folder renamed in place; null when the name is the one it has. */
  async function renameRootFolder(id: string, folderName: string): Promise<FolderMoveResult | null> {
    const project = await folderProject(id);
    const name = folderName.trim();
    if (hostFolderNameProblem(name)) throw new ProjectWriteError(400, 'invalid_request', t('projects.error.folderName'));
    if (project.root === null) throw new ProjectWriteError(409, 'folder_not_found', t('projects.error.noRoot'));
    const to = path.join(path.dirname(project.root), name);
    if (to === project.root) return null;
    const outcome = await deps.mover.move({ mode: 'move', from: project.root, to });
    if (!outcome.ok) throw new ProjectMoveRefused(outcome);
    return outcome.value;
  }

  /** POST /projects/:id/root `{ path }`: `target` becomes the root, the sessions at the old root (and their conversations) with it. */
  function rerootProjectTo(id: string, target: string): Promise<{ project: projectStore.Project; relocation: FolderMoveResult | null }> {
    return serially(async () => {
      const project = await folderProject(id);
      const to = path.resolve(target);
      if (!(await isDirectory(to))) throw noFolder(to);
      const facts = await folderFacts(to, await projectStore.listProjects());
      refuseUnlessOk(checkFolder('fixroot', facts, { projectId: project.id, name: project.name, root: project.root, links: project.links }));
      const from = project.root;
      if (from === null) {
        // A project from before roots had none: nothing was there to come along.
        await projectStore.rerootProject(id, null, to, true);
        return { project: found(await projectStore.getProject(id)), relocation: null };
      }
      const atRoot = (session: { projectId: string; cwd: string }) => session.projectId === id && session.cwd === from;
      const busy = await deps.busy(atRoot);
      if (busy.length > 0) throw new ProjectMoveRefused(refused(409, 'folder_move_busy', busy));
      const sessions = (await listAllSessions()).filter(atRoot);
      const conversations = sessions.flatMap((session) => (session.conversations ?? []).flatMap((conversation) => {
        const runtimeId = segmentRuntime(conversation)?.runtimeId;
        return runtimeId && conversation.providerSessionId ? [{ runtimeId, id: conversation.providerSessionId }] : [];
      }));
      const result = await deps.relocation.run({ mode: 'reroot', from, to, reroot: { projectId: id, sessionIds: sessions.map((session) => session.id), conversations } });
      return { project: found(await projectStore.getProject(id)), relocation: result };
    });
  }

  /** POST /projects/:id/root `{ keep: true }`: 「維持目前的根目錄」, not asked about again while it is the root. */
  function keepProjectRoot(id: string): Promise<projectStore.Project> {
    return serially(async () => {
      await folderProject(id);
      return found(await projectStore.keepRoot(id));
    });
  }

  return { renameRootFolder, rerootProjectTo, keepProjectRoot };
}
