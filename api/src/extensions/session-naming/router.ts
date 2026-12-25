import { Router } from 'express';
import { z } from 'zod';
import type { SessionNameSuggestions } from '../../contract/sessionNaming.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { Namer } from './namer.js';

// GET/PUT /session-naming/settings; POST /session-naming/sessions/:id/suggest,
// given up on (the CLI stopped) when the one asking goes away.

const settingsBody = z.object({ auto: z.boolean() }).strict();

export function createSessionNamingRouter(namer: Namer, { sendError }: ModuleHost['http']): Router {
  const router = Router();
  router.get('/settings', async (_req, res) => {
    res.json(await namer.getSettings());
  });
  router.put('/settings', async (req, res) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', parsed.error.message);
      return;
    }
    res.json(await namer.updateSettings(parsed.data));
  });
  router.post('/sessions/:id/suggest', async (req, res) => {
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    const result = await namer.suggest(req.params.id, abort.signal);
    if (result.ok) {
      res.json({ titles: result.titles } satisfies SessionNameSuggestions);
      return;
    }
    if (result.code === 'assist_failed') sendError(res, 502, 'assist_failed', `naming failed: ${result.reason}`, { reason: result.reason });
    else if (result.code === 'not_found') sendError(res, 404, 'not_found', 'not found');
    else if (result.code === 'assist_no_account') sendError(res, 409, 'assist_no_account', 'no AI-assist account and model picked');
    // cancelled: no one is there to answer.
  });
  return router;
}
