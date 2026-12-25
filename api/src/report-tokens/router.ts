import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { isLocalToolRequest } from '../auth/index.js';
import {
  REPORT_HOST, REPORT_TOKEN_DAYS_MAX, REPORT_TOKEN_NAME_MAX, type ReportTokenCreated, type ReportTokenList,
} from '../contract/reportTokens.js';
import { sendError } from '../http/errors.js';
import type { ReportTokenStore } from './store.js';

// Giving report tokens out, listing and taking them back: the hestia
// command on this host only (cli/reportToken.ts), as no screen does it.

const createSchema = z.object({
  name: z.string().trim().min(1).max(REPORT_TOKEN_NAME_MAX).regex(/^[\x21-\x7e]+$/),
  host: z.string().regex(REPORT_HOST),
  folder: z.string().max(4096).refine((folder) => path.isAbsolute(folder)),
  days: z.number().int().min(1).max(REPORT_TOKEN_DAYS_MAX),
}).strict();

export function reportTokensRouter(store: ReportTokenStore, projectOf: (folder: string) => Promise<string | null>): Router {
  const router = Router();
  router.use(async (req, res, next) => {
    if (!isLocalToolRequest(req)) {
      sendError(res, 403, 'login_required', 'report tokens are given out by the hestia command on this host');
      return;
    }
    await store.ready();
    next();
  });
  router.get('/', (_req, res) => { res.json({ reportTokens: store.list() } satisfies ReportTokenList); });
  router.post('/', async (req, res) => {
    const read = createSchema.safeParse(req.body);
    if (!read.success) {
      sendError(res, 400, 'invalid_request', `name, host, folder (a full path) and days (1–${REPORT_TOKEN_DAYS_MAX}) are required`);
      return;
    }
    const folder = path.resolve(read.data.folder);
    if (!(await projectOf(folder))) {
      sendError(res, 404, 'project_not_found', `no project here has the folder ${folder}`);
      return;
    }
    if (store.list().some((each) => each.name === read.data.name)) {
      sendError(res, 409, 'invalid_request', `there is a report token named ${read.data.name} already`);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(await store.issue({ ...read.data, folder }) satisfies ReportTokenCreated);
  });
  router.delete('/:id', async (req, res) => {
    if (!(await store.revoke(req.params.id))) {
      sendError(res, 404, 'not_found', 'no such report token');
      return;
    }
    res.json({ revoked: req.params.id });
  });
  return router;
}
