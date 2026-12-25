import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AssistResult } from '../assist/choice.js';
import { assist as defaultAssist, type Assist } from '../assist/settings.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';

// The AI-assist account:
// GET/PUT /assist/settings, GET /assist/profiles and /assist/models.
// Capability `assist`.

const nullableId = z.string().trim().min(1).max(200).nullable();
const settingsPatch = z.object({ profileId: nullableId, model: nullableId, effort: z.string().trim().min(1).max(50).nullable() }).partial().strict();

function send<T>(res: Response, result: AssistResult<T>): void {
  if (result.ok) {
    res.json(result.value);
    return;
  }
  sendError(res, result.status, result.code, result.message, result.params);
}

export function assistRouter(assist: Assist = defaultAssist): Router {
  const router = Router();
  router.get('/settings', async (_req, res) => {
    res.json(await assist.getSettings());
  });
  router.put('/settings', async (req, res) => {
    const parsed = parseRequest(res, settingsPatch, req.body);
    if (!parsed) return;
    send(res, await assist.updateSettings(parsed));
  });
  router.get('/profiles', async (_req, res) => {
    res.json({ profiles: await assist.listProfiles() });
  });
  router.get('/models', async (req, res) => {
    const { profileId, refresh } = req.query;
    if (typeof profileId !== 'string' || !profileId) {
      sendError(res, 400, 'invalid_request', 'profileId is required');
      return;
    }
    send(res, await assist.listModels(profileId, refresh === '1'));
  });
  return router;
}
