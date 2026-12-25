import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ErrorCode, ErrorParams } from '../contract/errors.js';
import type { ExternalPaneRef, ExternalTmuxList } from '../contract/externalTmux.js';
import { sendError } from '../http/errors.js';
import { AdoptError, type Adoptions } from './adopt.js';
import { isHestiaPane, isShellCommand, scanAll, scanOne, type ScanDeps, type ScannedPane } from './scan.js';
import type { ExternalServer } from './servers.js';

// /api/external-tmux. Only a person's own login
// may use it: the hestia command's local token — which every CLI in a
// Hestia pane can reach — may not list, type into or close the user's other
// tmux.

export type RouterDeps = {
  scan: ScanDeps;
  adoptions: Adoptions;
  resolveServer(name: string): Promise<ExternalServer | null>;
  socketDir(): Promise<string>;
  isLocalTool(req: Request): boolean;
  openHere(input: { pane: ScannedPane; project: { projectId: string } | { projectName: string } }): Promise<{ sessionId: string } | { code: 'project_not_found' }>;
  record(req: Request, sessionId: string, action: string, result: string, detail?: Record<string, unknown>): Promise<void>;
  log(line: string): void;
};

const LIST_CACHE_MS = 3_000;

const refSchema = {
  server: z.string().min(1).max(100),
  paneId: z.string().regex(/^%\d+$/),
  panePid: z.number().int().min(2),
};
const projectSchema = z.union([
  z.object({ projectId: z.string().min(1).max(200) }),
  z.object({ projectName: z.string().trim().min(1).max(200) }),
]);
const adoptSchema = z.object({
  ...refSchema,
  providerSessionId: z.string().regex(/^[0-9a-f-]{36}$/i),
  exit: z.enum(['hestia', 'user']),
  stopBackgroundWork: z.boolean().optional(),
}).and(projectSchema);
const openHereSchema = z.object(refSchema).and(projectSchema);
const closeSchema = z.object(refSchema);

// This module's own codes (contract/externalTmux.ts) beside Hestia's, the way device-invite/ sends its.
function fail(res: Response, status: number, code: string, message: string, params?: ErrorParams): void {
  sendError(res, status, code as ErrorCode, message, params);
}

export function createExternalTmuxRouter(deps: RouterDeps): Router {
  const router = Router();
  let cached: { at: number; list: ExternalTmuxList } | null = null;

  router.use((req, res, next) => {
    if (deps.isLocalTool(req)) {
      fail(res, 403, 'login_required', 'only the user\'s own login can reach the other tmux on this host');
      return;
    }
    next();
  });

  router.get('/', async (req, res) => {
    const fresh = req.query.refresh === '1';
    if (!fresh && cached && Date.now() - cached.at < LIST_CACHE_MS) {
      res.json(cached.list);
      return;
    }
    const panes = await scanAll(deps.scan);
    const list: ExternalTmuxList = { panes: panes.map((pane) => pane.pane), socketDir: await deps.socketDir(), scannedAt: new Date().toISOString() };
    cached = { at: Date.now(), list };
    res.json(list);
  });

  async function paneFor(res: Response, ref: ExternalPaneRef) {
    const server = await deps.resolveServer(ref.server);
    if (!server) {
      fail(res, 409, 'adopt_pane_changed', 'no such tmux server');
      return null;
    }
    if (await isHestiaPane(deps.scan, server, ref.paneId)) {
      fail(res, 409, 'external_pane_hestia', 'that is a Hestia session');
      return null;
    }
    const pane = await scanOne(deps.scan, server, ref);
    if (!pane) {
      fail(res, 409, 'adopt_pane_changed', 'this pane has changed; refresh the list');
      return null;
    }
    return pane;
  }

  router.post('/adopt', async (req, res) => {
    const parsed = adoptSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, 400, 'invalid_request', parsed.error.message);
      return;
    }
    const server = await deps.resolveServer(parsed.data.server);
    if (server && await isHestiaPane(deps.scan, server, parsed.data.paneId)) {
      fail(res, 409, 'external_pane_hestia', 'that is a Hestia session');
      return;
    }
    try {
      const status = await deps.adoptions.start(parsed.data);
      cached = null;
      deps.log(`[external-tmux] moving ${parsed.data.server} ${parsed.data.paneId} into Hestia (${parsed.data.exit} ends the old CLI)`);
      res.status(202).json(status);
    } catch (error) {
      if (!(error instanceof AdoptError)) throw error;
      fail(res, 409, error.code, error.message, error.params);
    }
  });

  router.get('/adoptions/:id', (req, res) => {
    const status = deps.adoptions.status(req.params.id);
    if (!status) {
      fail(res, 404, 'adoption_not_found', 'no such move');
      return;
    }
    res.json(status);
  });

  router.post('/adoptions/:id/cancel', (req, res) => {
    const status = deps.adoptions.cancel(req.params.id);
    if (!status) {
      fail(res, 404, 'adoption_not_found', 'no such move');
      return;
    }
    res.json(status);
  });

  router.post('/open-here', async (req, res) => {
    const parsed = openHereSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, 400, 'invalid_request', parsed.error.message);
      return;
    }
    const pane = await paneFor(res, parsed.data);
    if (!pane) return;
    const project = 'projectId' in parsed.data ? { projectId: parsed.data.projectId } : { projectName: parsed.data.projectName };
    const result = await deps.openHere({ pane, project });
    if ('code' in result) {
      fail(res, 404, result.code, 'project not found');
      return;
    }
    cached = null;
    await deps.record(req, result.sessionId, 'create', 'ok', { cwd: pane.pane.cwd, from: 'external_tmux' });
    res.status(201).json(result);
  });

  router.post('/close', async (req, res) => {
    const parsed = closeSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, 400, 'invalid_request', parsed.error.message);
      return;
    }
    const pane = await paneFor(res, parsed.data);
    if (!pane) return;
    // Only a pane this install moved a conversation in from: any other pane is the user's own.
    if (!pane.pane.adoptedInto) {
      fail(res, 403, 'external_pane_not_adopted', 'only a pane moved into Hestia can be closed here');
      return;
    }
    // Only a pane back at its shell: nothing that runs in it is ever ended here.
    if (!isShellCommand(pane.pane.command)) {
      fail(res, 409, 'external_pane_busy', 'a program is still running in the pane');
      return;
    }
    await deps.scan.run(pane.socketPath, ['kill-pane', '-t', parsed.data.paneId]);
    cached = null;
    deps.log(`[external-tmux] closed pane ${parsed.data.paneId} (tmux ${pane.pane.tmuxSession}) on server ${parsed.data.server} at the user's request`);
    await deps.record(req, pane.pane.adoptedInto.sessionId, 'external_pane_close', 'ok', { server: parsed.data.server, tmuxSession: pane.pane.tmuxSession });
    res.json({ ok: true });
  });

  return router;
}
