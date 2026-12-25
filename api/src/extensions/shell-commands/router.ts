import { Router } from 'express';
import type { ShellRunEvent, ShellRunsList } from '../../contract/shellRuns.js';
import type { ModuleHost, StreamProducer } from '../../module-host/types.js';
import type { ShellRuns } from './runs.js';

// Behind the API's own authentication, as the session's own routes are:
// any login or the local tool may read a session's runs.
export type ShellCommandsDeps = {
  runs: ShellRuns;
  /** Whether a session has a record (in the trash or not). */
  sessionExists(id: string): Promise<boolean>;
  http: ModuleHost['http'];
};

export function createShellCommandsRouter(deps: ShellCommandsDeps): Router {
  const router = Router();
  router.get('/:sessionId', async (req, res) => {
    const sessionId = String(req.params.sessionId);
    if (!(await deps.sessionExists(sessionId))) {
      deps.http.sendError(res, 404, 'not_found', 'not found');
      return;
    }
    res.json({ runs: await deps.runs.list(sessionId) } satisfies ShellRunsList);
  });
  return router;
}

/** GET /shell-commands/events?session=<id>: that session's runs as they change (ShellRunEvent). */
export function shellRunEvents(deps: Pick<ShellCommandsDeps, 'runs' | 'sessionExists'>): StreamProducer {
  return async (req, open) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session : '';
    if (!sessionId) return { status: 400, code: 'invalid_request', message: 'session is required' };
    if (!(await deps.sessionExists(sessionId))) return { status: 404, code: 'not_found', message: 'not found' };
    const sink = open();
    const off = deps.runs.onChanged((changed, run) => {
      if (changed === sessionId) sink.send({ type: 'shell_run', sessionId, run } satisfies ShellRunEvent);
    });
    sink.onClose(off);
  };
}
