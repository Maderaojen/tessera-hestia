import { Router } from 'express';
import { z } from 'zod';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import { SESSION_COLORS, type SessionColorSet, type SessionColorsList } from '../../contract/sessionColors.js';
import type { ModuleHost } from '../../module-host/types.js';
import { oneAtATime } from '../../contract/oneAtATime.js';
import { knownColors, type SessionColorsFile } from './store.js';

// Behind the API's own authentication, as renaming a session is
// (routes/sessions.ts PATCH): any login or the local tool may set one.
export type SessionColorsDeps = {
  store: JsonFileStore<SessionColorsFile>;
  /** Whether a session has a record (in the trash or not): a colour outlives the trash, not the purge. */
  sessionExists(id: string): Promise<boolean>;
  http: ModuleHost['http'];
};

const setSchema = z.object({ color: z.enum(SESSION_COLORS).nullable() });

export function createSessionColorsRouter(deps: SessionColorsDeps): Router {
  const router = Router();
  const { sendError } = deps.http;
  // One write at a time: each reads the file the last one left.
  const serially = oneAtATime();

  // Every colour; those of sessions purged since are dropped from the file.
  router.get('/', async (_req, res) => {
    const colors = await serially(async () => {
      const file = await deps.store.load();
      const kept: Record<string, string> = {};
      for (const [id, color] of Object.entries(file.colors)) if (await deps.sessionExists(id)) kept[id] = color;
      if (Object.keys(kept).length !== Object.keys(file.colors).length) await deps.store.save({ version: 1, colors: kept });
      return kept;
    });
    res.json({ colors: knownColors(colors) } satisfies SessionColorsList);
  });

  router.put('/:sessionId', async (req, res) => {
    const parsed = setSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', parsed.error.message);
      return;
    }
    const sessionId = String(req.params.sessionId);
    if (!(await deps.sessionExists(sessionId))) {
      sendError(res, 404, 'not_found', 'not found');
      return;
    }
    const { color } = parsed.data;
    await serially(async () => {
      const file = await deps.store.load();
      const colors = { ...file.colors };
      if (color) colors[sessionId] = color;
      else delete colors[sessionId];
      await deps.store.save({ version: 1, colors });
    });
    res.json({ sessionId, color } satisfies SessionColorSet);
  });

  return router;
}
