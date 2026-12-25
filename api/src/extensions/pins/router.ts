import { Router, type Request, type Response } from 'express';
import { isPinKind, PINS_MAX, type PinKind } from '../../contract/pins.js';
import type { ModuleHost } from '../../module-host/types.js';
import { NoSuchSession, PinsFull, type PinsService } from './service.js';
import { filePinKey, filePinOf, pinKeyOf, sessionPinOf } from './store.js';

// /api/pins (contract/pins.ts), behind the API's own authentication as
// the session colours are: any login or the local tool may pin.

export function createPinsRouter(deps: { pins: PinsService; http: ModuleHost['http'] }): Router {
  const router = Router();
  const { sendError } = deps.http;
  const invalid = (res: Response, message: string) => sendError(res, 400, 'invalid_request', message);

  router.get('/', async (_req, res) => {
    res.json(await deps.pins.list());
  });

  router.post('/:kind', async (req, res) => {
    const kind = req.params.kind;
    if (!isPinKind(kind)) { sendError(res, 404, 'not_found', 'not found'); return; }
    const body = (req.body ?? {}) as { pin?: unknown; before?: unknown };
    const key = pinKeyOf(kind, body.pin);
    const before = body.before === undefined || body.before === null ? null : pinKeyOf(kind, body.before);
    if (!key || (body.before !== undefined && body.before !== null && !before)) { invalid(res, `Expected a pin of ${kind}`); return; }
    try {
      res.json(await deps.pins.add(kind, key, before));
    } catch (err) {
      if (err instanceof PinsFull) { sendError(res, 409, 'pins_full', err.message, { limit: String(PINS_MAX) }); return; }
      if (err instanceof NoSuchSession) { sendError(res, 404, 'not_found', err.message); return; }
      throw err;
    }
  });

  const remove = async (res: Response, kind: PinKind, key: string | null) => {
    if (!key) { invalid(res, `Expected a pin of ${kind}`); return; }
    res.json(await deps.pins.remove(kind, key));
  };
  router.delete('/sessions/:sessionId', (req: Request, res) => remove(res, 'sessions', sessionPinOf(req.params.sessionId)));
  router.delete('/files', (req: Request, res) => {
    const project = typeof req.query.project === 'string' && req.query.project ? req.query.project : null;
    const pin = filePinOf({ project, path: req.query.path });
    return remove(res, 'files', pin ? filePinKey(pin) : null);
  });

  return router;
}
