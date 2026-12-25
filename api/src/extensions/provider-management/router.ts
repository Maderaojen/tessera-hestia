import { Router, type Request, type Response, type RequestHandler } from 'express';
import type { ModuleHost, ModuleLoginAccount } from '../../module-host/types.js';
import { ProviderError, type ProviderService } from './service.js';
import type { DeviceLogins } from './device-login.js';

export function createProviderRouter(deps: { requireLogin: RequestHandler; service: ProviderService; logins: DeviceLogins; accounts(): Promise<ModuleLoginAccount[]>; http: ModuleHost['http'] }): Router {
  const router = Router();
  const { sendError } = deps.http;
  const handle = (action: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
    try { await action(req, res); } catch (error) {
      const known = error instanceof ProviderError ? error : new ProviderError('operation_failed', 500);
      // A fixed, machine-readable reason, never process stderr or paths.
      sendError(res, known.status, 'provider_operation_failed', 'provider operation failed', { reason: known.code });
    }
  };
  router.use(deps.requireLogin);
  router.get('/', handle(async (_req, res) => { res.json(await deps.service.catalog()); }));
  router.post('/profiles', handle(async (req, res) => { res.status(201).json(await deps.service.create(req.body)); }));
  router.post('/install', handle(async (_req, res) => { res.json(await deps.service.install()); }));
  router.post('/profiles/:id/device-login', handle(async (req, res) => {
    const account = (await deps.accounts()).find((a) => a.id === req.params.id);
    if (!account) throw new ProviderError('not_found', 404);
    res.status(201).json(deps.logins.start(account));
  }));
  router.get('/device-logins/:id', handle(async (req, res) => { res.json(deps.logins.get(String(req.params.id))); }));
  router.delete('/device-logins/:id', handle(async (req, res) => { deps.logins.cancel(String(req.params.id)); res.sendStatus(204); }));
  return router;
}
