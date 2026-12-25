import { createHash } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { PairingStatus } from '../auth/pairing.js';
import { COMMAND_NAME } from '../config.js';
import type { ErrorCode } from '../contract/errors.js';
import type { DeviceInviteCode, DeviceInviteErrorCode, DeviceInviteSettings, DeviceInviteSshProblemCode, DeviceInviteStatus } from '../contract/deviceInvite.js';
import { pairBackendUrl } from '../device-joining/pairLink.js';
import { sendError } from '../http/errors.js';
import { t } from '../i18n/index.js';
import { requireLogin } from '../routes/login-guard.js';
import type { JoiningSwitch } from '../remote-control/shared.js';
import { sshProblemText } from '../ssh-access/problemText.js';
import type { OpenedSshInvite, SshInviteHint } from './sshInvite.js';

// A logged-in device sharing this computer's connection with one more. The code it shows is an ordinary pairing
// code — the one `hestia pair` gets — handed to a login instead of only to
// the local tool, so only within these limits:
// - only when the user has turned it on here (off by default);
// - only the user's own login, never the local tool token a CLI holds, and
//   never a local-only account's;
// - one at a time: asking again ends the code before, as does turning it off;
// - its status, cancelling and taking back its login only for the codes
//   given out here (by their digest), never for `hestia pair`'s.

export type DeviceInviteDeps = {
  /** Whether a paired device may add another: remote control on (remote-control/shared.ts). */
  store: JoiningSwitch;
  /** HESTIA_PUBLIC_URL, read on each request. */
  publicUrl: () => string | undefined;
  codes: {
    /** The inviting login goes with the code to the login it becomes (the login list's 由 … 邀請). */
    issue(grantedBy?: { kind: 'invite'; session: string; device: string | null }): string;
    status(code: string): PairingStatus;
    cancel(code: string): boolean;
    revoke(code: string): boolean;
    persistRevocations(): Promise<void>;
  };
  ttlMs: number;
  /** The request's login account; null for the local tool token. */
  account(req: Parameters<typeof requireLogin>[0]): { localOnly: boolean } | null;
  /** Which login invites (auth/index.ts's granterForRequest); `claimed` is the name it gives, for a login that has none. */
  inviter(req: Parameters<typeof requireLogin>[0], claimed: unknown): { session: string; device: string | null } | null;
  /** The SSH half (sshInvite.ts): opened for a request that asks for it; absent, never offered. */
  openSsh?: (hint: SshInviteHint, timeoutS: number, issue: () => string) => Promise<OpenedSshInvite>;
};

// Remembered codes, newest last: enough for any status a device still polls.
const KEPT_CODES = 20;

const putSchema = z.object({ enabled: z.boolean() });
const codeSchema = z.object({ code: z.string().min(1).max(64) });
// A host name or an IP address, as the inviting device reached sshd by.
const addressSchema = z.string().min(1).max(253).regex(/^[A-Za-z0-9.:[\]_-]+$/);
const askSchema = z.object({
  device: z.unknown().optional(),
  ssh: z.object({ addresses: z.array(addressSchema).max(4).optional(), sshPort: z.number().int().min(1).max(65535).optional() }).optional(),
});

function fail(res: Response, status: number, code: DeviceInviteErrorCode, message: string): void {
  // A module's codes are its own contract's; the body is Hestia's.
  sendError(res, status, code as unknown as ErrorCode, message);
}

/** The address another device can reach: HESTIA_PUBLIC_URL, if it is one off this machine. */
export function shareableBackendUrl(raw: string | undefined): string | null {
  const url = raw ? pairBackendUrl(raw) : null;
  return url && url.startsWith('https://') ? url : null;
}

export function createDeviceInviteRouter(deps: DeviceInviteDeps): Router {
  const router = Router();
  const given: string[] = [];
  let outstanding: string | null = null;
  // The SSH half given with the outstanding code, while it is open.
  let session: { close(): void } | null = null;
  // A code handed out, and the one its SSH half gave the device that came
  // in that way: status, cancel and revoke on the first follow the second.
  const cameBySsh = new Map<string, string>();
  const digest = (code: string) => createHash('sha256').update(code).digest('hex');
  const known = (code: string) => given.includes(digest(code));
  const remember = (code: string) => {
    given.push(digest(code));
    if (given.length > KEPT_CODES) given.shift();
  };
  const actual = (code: string) => cameBySsh.get(code) ?? code;

  function endOutstanding(): void {
    if (outstanding) deps.codes.cancel(outstanding);
    outstanding = null;
    session?.close();
    session = null;
  }

  async function settings(): Promise<DeviceInviteSettings> {
    const { enabled } = await deps.store.load();
    return { enabled, backendUrl: shareableBackendUrl(deps.publicUrl()) };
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
      fail(res, 403, 'device_invite_off', 'sharing the connection is turned off on this computer');
      return;
    }
    if (deps.account(req)?.localOnly !== false) {
      fail(res, 403, 'device_invite_local_only', 'a local-only account cannot share the connection');
      return;
    }
    const asked = askSchema.safeParse(req.body ?? {});
    if (!asked.success) {
      sendError(res, 400, 'invalid_request', 'ssh.addresses must be host names and ssh.sshPort a port');
      return;
    }
    const wantsSsh = asked.data.ssh !== undefined && deps.openSsh !== undefined;
    // An app that doesn't ask for the SSH half gets the address or nothing, as before.
    if (!current.backendUrl && !wantsSsh) {
      fail(res, 409, 'device_invite_no_address', 'HESTIA_PUBLIC_URL is not set to an address other devices reach');
      return;
    }
    endOutstanding();
    // Body `device`: the inviting device's own name, used only when its login has none.
    const inviter = deps.inviter(req, asked.data.device);
    const grant = inviter ? { kind: 'invite' as const, ...inviter } : undefined;
    const code = deps.codes.issue(grant);
    outstanding = code;
    remember(code);

    let ssh: DeviceInviteCode['ssh'] = null;
    let sshProblemCode: DeviceInviteSshProblemCode | undefined;
    let sshProblem: string | undefined;
    if (wantsSsh) {
      const hint = { addresses: asked.data.ssh?.addresses ?? [], sshPort: asked.data.ssh?.sshPort ?? null };
      // The device that comes in over SSH gets a code of its own, after its key is in; the address half's ends then.
      const opened = await deps.openSsh!(hint, Math.round(deps.ttlMs / 1000), () => {
        const bySsh = deps.codes.issue(grant);
        remember(bySsh);
        cameBySsh.set(code, bySsh);
        deps.codes.cancel(code);
        return bySsh;
      }).catch((error: unknown) => {
        // What went wrong stays in the host's log; the device is told only that it did.
        console.warn('[device-invite] the SSH half could not be opened:', error);
        return null;
      });
      if (!opened) {
        sshProblemCode = 'unexpected';
        sshProblem = t('cli.sshAuthorize.unexpected');
      } else if ('problem' in opened) {
        sshProblemCode = opened.problem.code;
        sshProblem = sshProblemText(opened.problem, COMMAND_NAME);
      } else if (outstanding !== code) {
        // Asked again (or turned off) while this one opened: it is already over.
        opened.close();
        void opened.cleanup();
      } else {
        ssh = opened.link;
        session = opened;
        void opened.finished.finally(() => {
          if (session === opened) session = null;
          void opened.cleanup();
        });
      }
    }
    if (!current.backendUrl && !ssh) {
      deps.codes.cancel(code);
      if (outstanding === code) outstanding = null;
      fail(res, 409, 'device_invite_no_address', sshProblem ?? 'no address other devices reach, and no SSH');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      code,
      backendUrl: current.backendUrl,
      expiresInMs: deps.ttlMs,
      ...(wantsSsh ? { ssh, ...(sshProblemCode ? { sshProblemCode, sshProblem } : {}) } : {}),
    } satisfies DeviceInviteCode);
  });

  // The routes below take the code in the body, never in the address.
  function knownCode(req: Parameters<typeof requireLogin>[0], res: Response): string | null {
    const parsed = codeSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'code is required');
      return null;
    }
    if (!known(parsed.data.code)) {
      fail(res, 404, 'device_invite_unknown_code', 'not a code given out for sharing');
      return null;
    }
    return parsed.data.code;
  }

  router.post('/code/status', requireLogin, (req, res) => {
    const code = knownCode(req, res);
    if (!code) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(deps.codes.status(actual(code)) satisfies DeviceInviteStatus);
  });

  router.post('/code/cancel', requireLogin, (req, res) => {
    const code = knownCode(req, res);
    if (!code) return;
    if (code === outstanding) endOutstanding();
    res.json({ ok: true, cancelled: deps.codes.cancel(actual(code)) || deps.codes.cancel(code) });
  });

  router.post('/code/revoke', requireLogin, async (req, res) => {
    const code = knownCode(req, res);
    if (!code) return;
    const revoked = deps.codes.revoke(actual(code));
    if (revoked) await deps.codes.persistRevocations();
    res.json({ ok: true, revoked });
  });

  return router;
}
