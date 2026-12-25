import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { SCROLL_REPORT_TRIGGERS, type ScrollReportKept } from '../../contract/scrollReport.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { ScrollReportStore } from './store.js';
import { SESSION_ID_MAX_CHARS } from '../../contract/sessionId.js';

// Only from a login (the app), never the local tool token a CLI holds. Its
// size is held by the server's own body limit (server.ts).
export type ScrollReportDeps = {
  store: ScrollReportStore;
  sessionExists(id: string): Promise<boolean>;
  http: Pick<ModuleHost['http'], 'sendError'>;
  requireLogin(req: Request, res: Response, next: NextFunction): void;
};

// `id` and `at` name the file: only what a uuid and an ISO time can hold.
const schema = z.object({
  id: z.uuid(),
  at: z.iso.datetime(),
  sessionId: z.string().min(1).max(SESSION_ID_MAX_CHARS),
  trigger: z.enum(SCROLL_REPORT_TRIGGERS),
  data: z.looseObject({ v: z.number().int().positive() }),
});

export function createScrollReportRouter(deps: ScrollReportDeps): Router {
  const router = Router();
  router.post('/', deps.requireLogin, async (req, res) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      deps.http.sendError(res, 400, 'invalid_request', parsed.error.message);
      return;
    }
    if (!(await deps.sessionExists(parsed.data.sessionId))) {
      deps.http.sendError(res, 404, 'not_found', 'not found');
      return;
    }
    await deps.store.save(parsed.data);
    res.status(201).json({ id: parsed.data.id } satisfies ScrollReportKept);
  });
  return router;
}
