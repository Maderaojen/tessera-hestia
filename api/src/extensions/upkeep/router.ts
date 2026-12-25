import { Router } from 'express';
import type { UpkeepReport } from '../../contract/upkeep.js';

export function createUpkeepRouter(report: () => UpkeepReport): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    res.json(report());
  });
  return router;
}
