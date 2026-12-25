import { Router } from 'express';
import { z } from 'zod';
import type { HostStatusAlertSettings, HostStuckJob } from '../../contract/hostStatus.js';
import type { IdleSessionsReport } from '../../contract/hostStatusUsage.js';
import type { ConversationFiles } from './files.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { HostStatusAlerts } from './alerts.js';
import type { HostStatusWatch } from './watch.js';

// Behind the login like every module route. Each GET is someone looking:
// it keeps the sampling going (watch.ts).
const alertsSchema = z.object({ enabled: z.boolean() });

export function createHostStatusRouter(
  watch: HostStatusWatch, alerts: HostStatusAlerts | null, { sendError }: ModuleHost['http'],
  stuck: () => Promise<HostStuckJob[] | undefined> = async () => undefined,
  usage: { idle?: () => Promise<IdleSessionsReport>; files?: ConversationFiles | null } = {},
): Router {
  const router = Router();
  // 工作階段 (idle.ts): the open sessions, their idle time and what they hold now.
  router.get('/sessions', async (_req, res, next) => {
    if (!usage.idle) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json((await usage.idle()) satisfies IdleSessionsReport);
  });
  // 對話檔案 (files.ts): the last count, a new one started in the background when it is old.
  router.get('/files', (_req, res, next) => {
    if (!usage.files) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json(usage.files.report());
  });
  // The alerts' switch (a host setting): reading it doesn't count as looking at the page.
  router.get('/alerts', async (_req, res, next) => {
    if (!alerts) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json((await alerts.settings()) satisfies HostStatusAlertSettings);
  });
  router.put('/alerts', async (req, res, next) => {
    if (!alerts) { next(); return; }
    const parsed = alertsSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'enabled is required');
      return;
    }
    res.json((await alerts.setEnabled(parsed.data.enabled)) satisfies HostStatusAlertSettings);
  });
  router.get('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // `?glance=1`: one reading for the status bar, not someone looking at the page (watch.ts).
    const reading = req.query.glance === '1' ? watch.glance() : watch.report();
    // The stuck heavy jobs beside the reading (stuck.ts); left out where the host doesn't say.
    const [report, jobs] = await Promise.all([reading, stuck()]);
    res.json(jobs ? { ...report, stuck: jobs } : report);
  });
  return router;
}
