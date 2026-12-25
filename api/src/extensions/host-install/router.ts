import { Router } from 'express';
import type { ModuleHost } from '../../module-host/types.js';
import { z } from 'zod';
import { RELEASE_VERSION } from '../../contract/hostInstall.js';
import type { HostInstall } from './service.js';

const upgradeBody = z.object({ atLeast: z.string().regex(RELEASE_VERSION) });

// Removing and upgrading take a person's login, never the local tool token
// an agent in a tmux pane could read (http/toolTokenLimits.ts).
export function createHostInstallRouter(service: HostInstall, http: ModuleHost['http']): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(service.report());
  });
  // 移除 Hestia: answered before the removal stops this backend.
  router.post('/uninstall', (_req, res) => {
    const started = service.uninstall();
    if (!started) {
      // The app shows 移除 only for a removable one (report().removable).
      http.sendError(res, 409, 'invalid_request', 'this install is not one the app removes (a source checkout, or no install.sh)');
      return;
    }
    res.status(202).json(started);
  });
  // 升級: only to newer than the app's version (atLeast), checked here first.
  router.get('/upgrade', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(service.upgradeStatus());
  });
  router.post('/upgrade', (req, res, next) => {
    const parsed = upgradeBody.safeParse(req.body);
    if (!parsed.success) {
      http.sendError(res, 400, 'invalid_request', 'atLeast: a release version');
      return;
    }
    service.upgrade(parsed.data.atLeast).then((answer) => {
      if (!answer) {
        http.sendError(res, 409, 'invalid_request', 'this install is not one the app upgrades (a source checkout)');
        return;
      }
      res.status(answer.started ? 202 : 200).json(answer);
    }, next);
  });
  return router;
}
