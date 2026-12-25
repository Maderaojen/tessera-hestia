import { Router } from 'express';
import type { DeployTimelineReport } from '../../contract/deployTimeline.js';
import { buildTimeline, type TimelineDeps } from './timeline.js';

// GET /api/deploy-timeline[?running=<commit>]: the timeline (timeline.ts),
// behind the API's own authentication. `running` is the commit the asking
// app's web files were built from: the answer then says whether it is the
// live one.
export const ROUTE_PATH = '/deploy-timeline';

export function createDeployTimelineRouter(deps: TimelineDeps): Router {
  const router = Router();
  router.get('/', async (req, res) => {
    const running = typeof req.query.running === 'string' ? req.query.running : null;
    const report: DeployTimelineReport = await buildTimeline(deps, running);
    res.set('Cache-Control', 'no-store').json(report);
  });
  return router;
}
