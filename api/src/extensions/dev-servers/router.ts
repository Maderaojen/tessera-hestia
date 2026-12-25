import { Router, type Response } from 'express';
import { z } from 'zod';
import { DEV_SERVER_NAME_MAX } from '../../contract/devServers.js';
import type { ModuleHost } from '../../module-host/types.js';
import { DevServerError } from './errors.js';
import type { DevServers } from './scan.js';

// /api/dev-servers, behind the login like
// every module route. GET looks (a few seconds kept); the rest change the
// host's records. 分享到 tailnet opens a port to every device of the
// tailnet, so only the user's own login may ask for it — checked here, on
// the server, not only by the app's menu: an agent's local tool token gets
// 403 login_required. Stopping a share takes away, so any login may.

const name = z.string().trim().min(1).max(DEV_SERVER_NAME_MAX);
const id = z.string().min(1).max(200);
const adoptSchema = z.object({ key: z.string().min(1).max(40), name, projectId: id.nullable(), sourceSessionId: id.nullable().optional() });
const updateSchema = z.object({ name: name.nullable().optional(), projectId: id.nullable().optional() })
  .refine((body) => body.name !== undefined || body.projectId !== undefined);

export type DevServersRouterDeps = {
  servers: DevServers;
  projectExists: (id: string) => Promise<boolean>;
  http: ModuleHost['http'];
  requireLogin: ModuleHost['auth']['requireLogin'];
};

export function createDevServersRouter({ servers, projectExists, http, requireLogin }: DevServersRouterDeps): Router {
  const router = Router();
  const fail = (res: Response, error: unknown) => {
    if (error instanceof DevServerError) { http.sendError(res, error.status, error.code, error.message, error.params); return; }
    // A command that failed or timed out (ps, lsof on a busy host): one line; anything else keeps its stack.
    if (error instanceof Error && 'cmd' in error) {
      const failed = error as Error & { cmd: unknown; killed?: boolean; code?: unknown };
      console.error(`[dev-servers] dev_servers_unreadable: ${String(failed.cmd)} ${failed.killed ? 'timed out' : `exit ${String(failed.code ?? '?')}`}`);
    } else console.error('[dev-servers] dev_servers_unreadable', error);
    http.sendError(res, 500, 'dev_servers_unreadable', 'the listening ports could not be read');
  };
  const checkProject = async (res: Response, projectId: string | null | undefined): Promise<boolean> => {
    if (!projectId || await projectExists(projectId)) return true;
    http.sendError(res, 404, 'not_found', 'no such project');
    return false;
  };

  router.get('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = typeof req.query.session === 'string' && req.query.session ? req.query.session : undefined;
    try {
      res.json(await servers.report(session));
    } catch (error) {
      fail(res, error);
    }
  });
  router.post('/adopt', async (req, res) => {
    const parsed = adoptSchema.safeParse(req.body);
    if (!parsed.success) { http.sendError(res, 400, 'invalid_request', 'key, name and projectId are required'); return; }
    if (!await checkProject(res, parsed.data.projectId)) return;
    try {
      res.status(201).json(await servers.adopt(parsed.data));
    } catch (error) {
      fail(res, error);
    }
  });
  router.patch('/:id', async (req, res) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) { http.sendError(res, 400, 'invalid_request', 'name or projectId is required'); return; }
    if (!await checkProject(res, parsed.data.projectId)) return;
    try {
      res.json(await servers.update(req.params.id, parsed.data));
    } catch (error) {
      fail(res, error);
    }
  });
  router.post('/:id/share', requireLogin, async (req, res) => {
    try {
      const { server, created } = await servers.share(String(req.params.id));
      res.status(created ? 201 : 200).json(server);
    } catch (error) {
      fail(res, error);
    }
  });
  router.delete('/:id/share', async (req, res) => {
    try {
      res.json(await servers.unshare(String(req.params.id)));
    } catch (error) {
      fail(res, error);
    }
  });
  router.delete('/:id', async (req, res) => {
    try {
      await servers.forget(req.params.id);
      res.json({ id: req.params.id });
    } catch (error) {
      fail(res, error);
    }
  });
  return router;
}
