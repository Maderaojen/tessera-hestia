// GET/PUT /api/host-access (contract/hostAccess.ts, capability
// host_access), for apps from before 遠端控制: their 讓誰連進來's tailnet
// switch reads and writes remote control. Take it out — with
// contract/hostAccess.ts and the capability — a release after the apps
// that read it are gone (docs/plans/connect-tightening.md 第 2 階段「舊 API」).
import { Router } from 'express';
import { HOST_ACCESS_VERSION, type HostAccessResponse } from '../contract/hostAccess.js';
import { sendError } from '../http/errors.js';
import { reachedBy as wayOf, type ReachedBy } from './access.js';
import type { RemoteControlStore } from './store.js';

// An older app knows three ways. The SSH listener is cut off by the same
// switch as the tailnet (access.ts wayAllowed), so it says 'tailnet': its
// switch turned off cuts this device off too.
const legacyWay = (way: ReachedBy): HostAccessResponse['reachedBy'] => (way === 'ssh' ? 'tailnet' : way);
const reachedBy = (req: Parameters<typeof wayOf>[0]) => legacyWay(wayOf(req));

function body(on: boolean, way: HostAccessResponse['reachedBy']): HostAccessResponse {
  return { version: HOST_ACCESS_VERSION, tailnet: on, localNetwork: false, reachedBy: way };
}

export function hostAccessRouter(store: RemoteControlStore): Router {
  const router = Router();
  router.get('/', (req, res) => {
    res.json(body(store.current().on, reachedBy(req)));
  });
  router.put('/', async (req, res) => {
    const tailnet = (req.body as Record<string, unknown> | undefined)?.tailnet;
    if (typeof tailnet !== 'boolean') {
      sendError(res, 400, 'invalid_request', 'tailnet must be true or false');
      return;
    }
    try {
      const control = await store.update({ on: tailnet });
      console.log(`[remote-control] ${tailnet ? 'on' : 'off'} (an older app's tailnet switch, from ${reachedBy(req)})`);
      res.json(body(control.on, reachedBy(req)));
    } catch (error) {
      console.error('[remote-control] remote_control_unwritable', error);
      sendError(res, 500, 'host_access_unwritable', 'the setting could not be written');
    }
  });
  return router;
}
