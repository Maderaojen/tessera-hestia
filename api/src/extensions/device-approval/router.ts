import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type {
  DeviceApprovalErrorCode, DeviceApprovalOutcome, DeviceApprovalRequestCreated, DeviceApprovalRequestInfo, DeviceApprovalSettings,
} from '../../contract/deviceApproval.js';
import type { ModuleHost } from '../../module-host/types.js';
import { POLL_MS, type Approver, type RequestStore } from './requests.js';

// A signed-in phone approving another device's sign-in. Two routers:
//
// - open (no login; mounted before server.ts's requireAuth, through
//   createApp's publicRoutes, which only built-in code can pass): the asking
//   device makes a request, polls it with its secret, gives up. While the
//   feature is off they step aside (`next('router')`), so the answer is the
//   one any unknown path gets from an anonymous caller — nothing tells
//   anyone it exists. A wrong secret or an unknown request counts as a
//   failed sign-in from that source (the login lockout), and reads as
//   expired.
// - signed in (the user's own login only; never the local tool token, never
//   a local-only account's): the switch, and looking up, allowing,
//   declining, following and taking back a request.

export type DeviceApprovalDeps = {
  /** The one switch for 讓新裝置登入 (ModuleHost `pairing.joining`). */
  store: { load(): Promise<{ enabled: boolean }>; save(state: { enabled: boolean }): Promise<void> };
  requests: RequestStore;
  /** The request's login account; null for the local tool token. */
  account(req: Request): { localOnly: boolean } | null;
  /** Which login allows (auth/index.ts's granterForRequest); `claimed` is the name it gives, for a login that has none. */
  approver(req: Request, claimed: unknown): Approver | null;
  /** Who is asking, for the limits and the lockout (auth/index.ts's loginSource). */
  source(req: Request): string;
  lockout: { locked(source: string): boolean; failed(source: string): void };
  persistRevocations(): Promise<void>;
  requireLogin: ModuleHost['auth']['requireLogin'];
  http: ModuleHost['http'];
};

const putSchema = z.object({ enabled: z.boolean() });
const createSchema = z.object({ device: z.string().max(200).optional() });
const pollSchema = z.object({ requestId: z.string().min(1).max(64), secret: z.string().min(1).max(128) });
const idSchema = z.object({ requestId: z.string().min(1).max(64) });

export function createDeviceApprovalRouters(deps: DeviceApprovalDeps): { open: Router; signedIn: Router } {
  const { sendError } = deps.http;
  // A module's codes are its own contract's; the body is Hestia's.
  const fail = (res: Response, status: number, code: DeviceApprovalErrorCode, message: string): void => sendError(res, status, code, message);
  const enabled = async () => (await deps.store.load()).enabled;

  // ---- open ----
  const open = Router();
  open.use(async (_req: Request, _res: Response, next: NextFunction) => {
    next((await enabled()) ? undefined : 'router');
  });

  open.post('/requests', (req, res) => {
    const source = deps.source(req);
    if (deps.lockout.locked(source)) {
      fail(res, 429, 'device_approval_busy', 'too many sign-in requests — try again later');
      return;
    }
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'device must be a short string');
      return;
    }
    const made = deps.requests.create({ device: parsed.data.device, userAgent: req.headers['user-agent'], source });
    if (!made.ok) {
      fail(res, 429, 'device_approval_busy', 'too many sign-in requests — try again later');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ requestId: made.requestId, secret: made.secret, expiresInMs: made.expiresInMs, pollMs: POLL_MS } satisfies DeviceApprovalRequestCreated);
  });

  function poll(req: Request, res: Response): { requestId: string; secret: string; source: string } | null {
    const source = deps.source(req);
    if (deps.lockout.locked(source)) {
      fail(res, 429, 'device_approval_busy', 'too many sign-in requests — try again later');
      return null;
    }
    const parsed = pollSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'requestId and secret are required');
      return null;
    }
    return { ...parsed.data, source };
  }

  open.post('/requests/status', (req, res) => {
    const asked = poll(req, res);
    if (!asked) return;
    const status = deps.requests.status(asked.requestId, asked.secret);
    if (!status) deps.lockout.failed(asked.source);
    res.setHeader('Cache-Control', 'no-store');
    res.json(status ?? { status: 'expired' });
  });

  open.post('/requests/cancel', (req, res) => {
    const asked = poll(req, res);
    if (!asked) return;
    if (!deps.requests.cancel(asked.requestId, asked.secret)) deps.lockout.failed(asked.source);
    res.json({ ok: true });
  });

  // ---- signed in ----
  const signedIn = Router();
  signedIn.use(deps.requireLogin);

  signedIn.get('/', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enabled: await enabled() } satisfies DeviceApprovalSettings);
  });

  signedIn.put('/', async (req, res) => {
    const parsed = putSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'enabled is required');
      return;
    }
    if (parsed.data.enabled && deps.account(req)?.localOnly !== false) {
      fail(res, 403, 'device_approval_local_only', 'a local-only account cannot let other devices in');
      return;
    }
    await deps.store.save({ enabled: parsed.data.enabled });
    if (!parsed.data.enabled) deps.requests.endAll();
    res.json({ enabled: parsed.data.enabled } satisfies DeviceApprovalSettings);
  });

  // The routes below act on a request: on, and the user's own full login.
  async function allowed(req: Request, res: Response): Promise<string | null> {
    if (!(await enabled())) {
      fail(res, 403, 'device_approval_off', 'approving other devices’ sign-ins is turned off on this host');
      return null;
    }
    if (deps.account(req)?.localOnly !== false) {
      fail(res, 403, 'device_approval_local_only', 'a local-only account cannot let other devices in');
      return null;
    }
    const parsed = idSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'requestId is required');
      return null;
    }
    return parsed.data.requestId;
  }

  const unknown = (res: Response) => fail(res, 404, 'device_approval_unknown', 'no such sign-in request, or it has expired');

  signedIn.post('/lookup', async (req, res) => {
    const id = await allowed(req, res);
    if (!id) return;
    const info = deps.requests.lookup(id);
    if (!info) return unknown(res);
    res.setHeader('Cache-Control', 'no-store');
    res.json(info satisfies DeviceApprovalRequestInfo);
  });

  for (const [path, allow] of [['/approve', true], ['/deny', false]] as const) {
    signedIn.post(path, async (req, res) => {
      const id = await allowed(req, res);
      if (!id) return;
      // `device`: the allowing device's own name, used only when its login has none.
      const approver = allow ? deps.approver(req, (req.body as { device?: unknown } | undefined)?.device) ?? undefined : undefined;
      const result = deps.requests.decide(id, allow, approver);
      if (result === 'unknown') return unknown(res);
      if (result === 'decided') return fail(res, 409, 'device_approval_decided', 'this sign-in request was already answered');
      res.json({ ok: true });
    });
  }

  signedIn.post('/status', async (req, res) => {
    const id = await allowed(req, res);
    if (!id) return;
    const outcome = deps.requests.outcome(id);
    if (!outcome) return unknown(res);
    res.setHeader('Cache-Control', 'no-store');
    res.json(outcome satisfies DeviceApprovalOutcome);
  });

  signedIn.post('/revoke', async (req, res) => {
    const id = await allowed(req, res);
    if (!id) return;
    const revoked = deps.requests.revoke(id);
    if (revoked === null) return unknown(res);
    if (revoked) await deps.persistRevocations();
    res.json({ ok: true, revoked });
  });

  return { open, signedIn };
}
