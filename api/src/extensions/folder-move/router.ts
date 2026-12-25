import { Router, type RequestHandler, type Response } from 'express';
import { FOLDER_MOVE_VERSION, type FolderMoveOutcome, type FolderMovePlan } from '../../contract/folderMove.js';
import type { ModuleHost } from '../../module-host/types.js';

// /api/folder-move: POST /plan previews, POST /
// moves (or relinks) and updates every owner of the paths, POST /:id/retry
// runs the owners that failed again. Only the user's own login (a move of
// the user's folders is theirs to decide, not an agent's with the tool token).
// The checks, the rename and the owners are the core's
// (ModuleHost.relocation planMove, move, retryMove): this is their routes.

export type FolderMoveDeps = {
  relocation: Pick<NonNullable<ModuleHost['relocation']>, 'planMove' | 'move' | 'retryMove'>;
  requireLogin: RequestHandler;
};

/** A refusal as Hestia's error body (its `error` the same text, for PWAs before error codes); else the value. */
function answer<T>(res: Response, outcome: FolderMoveOutcome<T>, send: (value: T) => unknown): void {
  if (!outcome.ok) {
    res.status(outcome.status).json({ ...outcome.refusal, error: outcome.refusal.message });
    return;
  }
  res.json(send(outcome.value));
}

export function createFolderMoveRouter(deps: FolderMoveDeps): Router {
  const router = Router();
  router.use(deps.requireLogin);

  router.post('/plan', async (req, res) => {
    answer(res, await deps.relocation.planMove(req.body), ({ request, owners }): FolderMovePlan => ({ version: FOLDER_MOVE_VERSION, ...request, owners }));
  });

  router.post('/', async (req, res) => {
    answer(res, await deps.relocation.move(req.body), (result) => result);
  });

  router.post('/:id/retry', async (req, res) => {
    answer(res, await deps.relocation.retryMove(String(req.params.id)), (result) => result);
  });

  return router;
}
