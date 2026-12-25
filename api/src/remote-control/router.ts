// GET/PUT /api/remote-control (contract/remoteControl.ts, capability
// remote_control): the settings page's 遠端控制, and `hestia connect`'s
// question. Behind the login, and behind the gate (gate.ts): whoever reads
// it got in, so while it is off only this computer does — turning it on is
// always done at the computer itself. `reachedBy` and `scope` tell the
// page whether turning it off cuts this very device off (it asks first).
// The hestia command's token may only turn it on (the pairing commands);
// off takes a login (http/toolTokenLimits.ts).
import { Router } from 'express';
import { requestScope, sessionForRequest } from '../auth/index.js';
import { REMOTE_CONTROL_VERSION, type RemoteControlResponse } from '../contract/remoteControl.js';
import { sendError } from '../http/errors.js';
import { listPairedDevices } from '../auth/index.js';
import { reachedBy } from './access.js';
import type { RemoteControlStore } from './store.js';
import { remoteWays, type WayDeps } from './ways.js';

export function remoteControlRouter(store: RemoteControlStore, ways: WayDeps): Router {
  const router = Router();
  async function body(req: Parameters<typeof reachedBy>[0] & { query?: unknown }): Promise<RemoteControlResponse> {
    return {
      version: REMOTE_CONTROL_VERSION,
      on: store.current().on,
      ways: await remoteWays(ways),
      devices: listPairedDevices(sessionForRequest(req)?.token ?? null),
      reachedBy: reachedBy(req),
      scope: requestScope(req),
      away: ways.away ? await ways.away().catch(() => null) : null,
    };
  }
  router.get('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await body(req));
  });
  router.put('/', async (req, res) => {
    const on = (req.body as Record<string, unknown> | undefined)?.on;
    if (typeof on !== 'boolean') {
      sendError(res, 400, 'invalid_request', 'on must be true or false');
      return;
    }
    try {
      await store.update({ on });
      console.log(`[remote-control] ${on ? 'on' : 'off'} (changed from ${reachedBy(req)}, ${requestScope(req) ?? 'the hestia command'})`);
    } catch (error) {
      console.error('[remote-control] remote_control_unwritable', error);
      sendError(res, 500, 'remote_control_unwritable', 'the setting could not be written');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(await body(req));
  });
  return router;
}
