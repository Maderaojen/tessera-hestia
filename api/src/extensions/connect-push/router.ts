import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ConnectPushCode, ConnectPushErrorCode, ConnectPushSettings, ConnectPushStatus } from '../../contract/connectPush.js';
import type { ModuleHost, ModulePairingGrant, ModulePairingStatus } from '../../module-host/types.js';

// The host's whole part in pushing a connection: a one-use pairing code for a signed-in device that is about to
// deliver it, itself, to the device it scanned. The host sends nothing
// anywhere. The code is an ordinary pairing code (`hestia pair`'s), handed
// to a login instead of only to the local tool, so only within these limits:
// - only when the user has turned it on here (off by default);
// - only the user's own login, never the local tool token a CLI holds, and
//   never a local-only account's;
// - one at a time: asking again ends the code before, as does turning it off;
// - its status, cancelling and taking back its login only for the codes
//   given out here (by their digest).
// That the phone asks only after the comparison code was typed is the
// app's rule (the host can't see it); see the spec's threat table.

export type ConnectPushDeps = {
  /** The one switch for 讓新裝置登入 (ModuleHost `pairing.joining`). */
  store: { load(): Promise<{ enabled: boolean }>; save(state: { enabled: boolean }): Promise<void> };
  /** HESTIA_PUBLIC_URL, read on each request. */
  publicUrl: () => string | undefined;
  codes: {
    /** The pushing login goes with the code to the login it becomes (the login list's 由 … 傳送). */
    issue(grantedBy?: ModulePairingGrant): string;
    status(code: string): ModulePairingStatus;
    cancel(code: string): boolean;
    revoke(code: string): boolean;
    persistRevocations(): Promise<void>;
  };
  ttlMs: number;
  /** Tidies an address for a pairing link (ModuleHost pairing.backendUrl). */
  backendUrl(input: string): string | null;
  /** The request's login account; null for the local tool token. */
  account(req: Request): { localOnly: boolean } | null;
  /** Which login pushes (auth/index.ts's granterForRequest); `claimed` is the name it gives, for a login that has none. */
  pusher(req: Request, claimed: unknown): { session: string; device: string | null } | null;
  requireLogin: ModuleHost['auth']['requireLogin'];
  http: ModuleHost['http'];
};

const KEPT_CODES = 20;
const putSchema = z.object({ enabled: z.boolean() });
const codeSchema = z.object({ code: z.string().min(1).max(64) });

/** The address another device can reach: HESTIA_PUBLIC_URL, if it is an https one off this machine. */
export function pushableBackendUrl(raw: string | undefined, backendUrl: (input: string) => string | null): string | null {
  const url = raw ? backendUrl(raw) : null;
  return url && url.startsWith('https://') ? url : null;
}

export function createConnectPushRouter(deps: ConnectPushDeps): Router {
  const router = Router();
  const { requireLogin } = deps;
  const { sendError } = deps.http;
  // A module's codes are its own contract's; the body is Hestia's.
  const fail = (res: Response, status: number, code: ConnectPushErrorCode, message: string): void => sendError(res, status, code, message);
  const given: string[] = [];
  let outstanding: string | null = null;
  const digest = (code: string) => createHash('sha256').update(code).digest('hex');
  const known = (code: string) => given.includes(digest(code));

  function endOutstanding(): void {
    if (outstanding) deps.codes.cancel(outstanding);
    outstanding = null;
  }

  async function settings(): Promise<ConnectPushSettings> {
    const { enabled } = await deps.store.load();
    return { enabled, backendUrl: pushableBackendUrl(deps.publicUrl(), deps.backendUrl) };
  }

  router.get('/', requireLogin, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await settings());
  });

  router.put('/', requireLogin, async (req, res) => {
    const parsed = putSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'enabled is required');
      return;
    }
    await deps.store.save({ enabled: parsed.data.enabled });
    if (!parsed.data.enabled) endOutstanding();
    res.json(await settings());
  });

  router.post('/code', requireLogin, async (req, res) => {
    const current = await settings();
    if (!current.enabled) {
      fail(res, 403, 'connect_push_off', 'pushing the connection is turned off on this host');
      return;
    }
    if (deps.account(req)?.localOnly !== false) {
      fail(res, 403, 'connect_push_local_only', 'a local-only account cannot push the connection');
      return;
    }
    if (!current.backendUrl) {
      fail(res, 409, 'connect_push_no_address', 'HESTIA_PUBLIC_URL is not set to an address other devices reach');
      return;
    }
    endOutstanding();
    const pusher = deps.pusher(req, (req.body as { device?: unknown } | undefined)?.device);
    const code = deps.codes.issue(pusher ? { kind: 'push', ...pusher } : undefined);
    outstanding = code;
    given.push(digest(code));
    if (given.length > KEPT_CODES) given.shift();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ code, backendUrl: current.backendUrl, expiresInMs: deps.ttlMs } satisfies ConnectPushCode);
  });

  // The routes below take the code in the body, never in the address.
  function knownCode(req: Request, res: Response): string | null {
    const parsed = codeSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'code is required');
      return null;
    }
    if (!known(parsed.data.code)) {
      fail(res, 404, 'connect_push_unknown_code', 'not a code given out for pushing');
      return null;
    }
    return parsed.data.code;
  }

  router.post('/code/status', requireLogin, (req, res) => {
    const code = knownCode(req, res);
    if (!code) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(deps.codes.status(code) satisfies ConnectPushStatus);
  });

  router.post('/code/cancel', requireLogin, (req, res) => {
    const code = knownCode(req, res);
    if (!code) return;
    if (code === outstanding) outstanding = null;
    res.json({ ok: true, cancelled: deps.codes.cancel(code) });
  });

  router.post('/code/revoke', requireLogin, async (req, res) => {
    const code = knownCode(req, res);
    if (!code) return;
    const revoked = deps.codes.revoke(code);
    if (revoked) await deps.codes.persistRevocations();
    res.json({ ok: true, revoked });
  });

  return router;
}
