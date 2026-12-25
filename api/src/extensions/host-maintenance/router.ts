import { Router } from 'express';
import type { HostMaintenance } from './service.js';

export function createHostMaintenanceRouter(service: HostMaintenance): Router {
  const router = Router();
  router.get('/', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store').json(await service.report());
    } catch (error) {
      next(error);
    }
  });
  // 重新檢查: the publishers again (at most once a minute) and the versions here.
  router.post('/check', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store').json(await service.check({ manual: true }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
