// 連線方式 › 加上 over the API (capability ssh_device_key; contract/
// sshAccess.ts): behind the login and remote control's gate (server.ts),
// and checked again here on the server — adding a key takes a remote login
// (a device paired from elsewhere) while remote control is on. Removing
// one's own lines and reading or saving the way in from outside take any
// login. A login that ends in any way (已配對的裝置's 移除, the device
// signing out, a code taken back, a login that lapsed or was dropped at
// startup) takes its lines with it (takeBackRevokedLogins, on auth/index.ts
// onLoginSessionEnded, and a reconcile when wired). Saving the way in from
// outside takes a login, never the local tool token (http/toolTokenLimits.ts).
import { Router } from 'express';
import { isLoginSessionLive, loginSessionIdForRequest, onLoginSessionEnded, requestScope } from '../auth/index.js';
import {
  SSH_DEVICE_KEY_VERSION, type SshAccessInfo, type SshDeviceKeyRemove, type SshDeviceKeyRemoved, type SshDeviceKeyRequest, type SshForwardUsed, type SshForwardUsedResponse,
  type SshOutsideResponse, type SshOutsideUpdate,
} from '../contract/sshAccess.js';
import { cameOverSsh } from '../ssh-forward/listener.js';
import { forwardUsed } from './forwardMove.js';
import { sendError } from '../http/errors.js';
import { parsePublicKey, safeComment } from './authorizedKeys.js';
import { addDeviceKey, removeDeviceKeys, sshdPasswordAuth, type DeviceKeyDeps } from './deviceKeys.js';
import { parseOutsideAddress } from './outsideAddress.js';

const MAX_PUBLIC_KEY = 8192;
const MAX_LABEL = 256;
const MAX_ADDRESS = 300;

/** A request body as it came: the contract's fields, each still to be checked. */
type Unchecked<T> = { [K in keyof T]?: unknown };

export type DeviceKeyRouterDeps = DeviceKeyDeps & {
  /** Whether remote control is on now (remote-control/store.ts). */
  remoteControlOn: () => boolean;
  saveOutsideAddress: (endpoint: ReturnType<typeof parseOutsideAddress>) => Promise<void>;
  log?: Log;
};

type Log = (message: string, error?: unknown) => void;
const defaultLog: Log = (message, error) => (error ? console.error(message, error) : console.log(message));

/**
 * Whatever way a login ends (taken back or lapsed: an SSH line is a way in
 * and never outlives its login), its lines go with it. Wired once by
 * main.ts beside the router (not inside it: an app made twice, as tests do,
 * would listen twice and never stop), after the saved logins are read:
 * wiring also takes back the lines of every recorded login that no longer
 * holds (`isLive`, auth/index.ts isLoginSessionLive) — ones that ended at startup
 * or while nothing listened. Returns the way to stop listening.
 */
export function takeBackRevokedLogins(deps: DeviceKeyDeps, log: Log = defaultLog, isLive: (login: string) => boolean = isLoginSessionLive): () => void {
  const takeBack = (login: string) => removeDeviceKeys(login, deps).then(
    (removed) => { if (removed) log(`[ssh-access] a removed device's SSH key taken back (${removed} line${removed === 1 ? '' : 's'})`); },
    (error: unknown) => log('[ssh-access] ssh_key_unwritable: a removed device\'s SSH key could not be taken back', error),
  );
  const stop = onLoginSessionEnded((login) => { void takeBack(login); });
  void deps.store.list().then(
    async (records) => {
      const ended = [...new Set(records.filter((record) => record.port === deps.hestiaPort).map((record) => record.login))].filter((login) => !isLive(login));
      for (const login of ended) await takeBack(login);
    },
    (error: unknown) => log('[ssh-access] ssh_device_keys_unreadable: the recorded device keys could not be read', error),
  );
  return stop;
}

export function deviceKeyRouter(deps: DeviceKeyRouterDeps): Router {
  const log = deps.log ?? defaultLog;
  const router = Router();

  router.get('/device', async (_req, res) => {
    const forwardPort = deps.forwardPort();
    const answer: SshAccessInfo = {
      version: SSH_DEVICE_KEY_VERSION,
      outside: await deps.outsideAddress().catch(() => null),
      passwordAuth: await sshdPasswordAuth(deps),
      ...(forwardPort !== null ? { forwardPort } : {}),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(answer);
  });

  router.post('/device-key', async (req, res) => {
    const login = loginSessionIdForRequest(req);
    // This computer reaches itself: no SSH way to add, and the local tool has no device.
    if (!login || requestScope(req) !== 'remote') {
      sendError(res, 403, 'ssh_needs_remote_login', 'only a device paired from elsewhere adds an SSH way');
      return;
    }
    if (!deps.remoteControlOn()) {
      sendError(res, 403, 'remote_control_off', 'remote control is off on this host');
      return;
    }
    const body = (req.body ?? {}) as Unchecked<SshDeviceKeyRequest>;
    const text = typeof body.publicKey === 'string' && body.publicKey.length <= MAX_PUBLIC_KEY ? body.publicKey : null;
    const key = text ? parsePublicKey(text) : null;
    if (!key) {
      sendError(res, 400, 'invalid_request', 'publicKey (an ed25519 or RSA public key line) is required');
      return;
    }
    const label = safeComment(typeof body.label === 'string' ? body.label.slice(0, MAX_LABEL) : '') || 'hestia-device';
    try {
      const added = await addDeviceKey(key, label, login, deps);
      if (!added.ok) {
        const { refusal } = added;
        if (refusal.code === 'ssh_unavailable') sendError(res, 409, 'ssh_unavailable', `SSH here can't take a key (${refusal.reason})`, { reason: refusal.reason, command: deps.commandName });
        else if (refusal.code === 'ssh_key_conflict') sendError(res, 409, 'ssh_key_conflict', 'the key is in authorized_keys in a form Hestia did not write; left alone');
        else sendError(res, 500, 'ssh_key_unwritable', 'authorized_keys could not be written', refusal.chmod ? { chmod: refusal.chmod } : undefined);
        return;
      }
      log(`[ssh-access] a device added its SSH key (${added.answer.result}, ${key.fingerprint})`);
      res.setHeader('Cache-Control', 'no-store');
      res.json(added.answer);
    } catch (error) {
      log('[ssh-access] ssh_key_unwritable', error);
      sendError(res, 500, 'ssh_key_unwritable', 'authorized_keys could not be written');
    }
  });

  router.delete('/device-key', async (req, res) => {
    const login = loginSessionIdForRequest(req);
    if (!login) {
      sendError(res, 403, 'ssh_needs_remote_login', 'only a device\'s own login removes its SSH key');
      return;
    }
    const text = (req.body as Unchecked<SshDeviceKeyRemove> | undefined)?.publicKey;
    const named = typeof text === 'string' && text.length <= MAX_PUBLIC_KEY ? parsePublicKey(text) : null;
    try {
      const answer: SshDeviceKeyRemoved = { removed: await removeDeviceKeys(login, deps, named) };
      res.json(answer);
    } catch (error) {
      log('[ssh-access] ssh_key_unwritable', error);
      sendError(res, 500, 'ssh_key_unwritable', 'authorized_keys could not be written');
    }
  });

  // A device whose SSH way now forwards to the SSH listener (forwardMove.ts):
  // its key's line loses the API's own port. Only a request on the
  // listener itself shows that; anywhere else nothing changes.
  router.post('/forward-used', async (req, res) => {
    const text = (req.body as Unchecked<SshForwardUsed> | undefined)?.publicKey;
    if (typeof text !== 'string' || text.length > MAX_PUBLIC_KEY || !parsePublicKey(text)) {
      sendError(res, 400, 'invalid_request', 'publicKey (an ed25519 or RSA public key line) is required');
      return;
    }
    if (!cameOverSsh(req)) {
      const answer: SshForwardUsedResponse = { result: 'not_forwarded' };
      res.json(answer);
      return;
    }
    try {
      const result = await forwardUsed(text, deps);
      if (result === 'invalid') {
        sendError(res, 400, 'invalid_request', 'publicKey (an ed25519 or RSA public key line) is required');
        return;
      }
      if (result === 'narrowed') log('[ssh-access] a device moved to the SSH listener: its key forwards only there now');
      const answer: SshForwardUsedResponse = { result };
      res.json(answer);
    } catch (error) {
      log('[ssh-access] ssh_key_unwritable', error);
      sendError(res, 500, 'ssh_key_unwritable', 'authorized_keys could not be written');
    }
  });

  router.put('/outside', async (req, res) => {
    const address = (req.body as Unchecked<SshOutsideUpdate> | undefined)?.address;
    if (address !== null && (typeof address !== 'string' || address.length > MAX_ADDRESS)) {
      sendError(res, 400, 'invalid_ssh_address', 'address must be host, host:port or null');
      return;
    }
    const endpoint = address === null || address.trim() === '' ? null : parseOutsideAddress(address);
    if (address !== null && address.trim() !== '' && !endpoint) {
      sendError(res, 400, 'invalid_ssh_address', 'address must be host, host:port or null');
      return;
    }
    try {
      await deps.saveOutsideAddress(endpoint);
    } catch (error) {
      log('[ssh-access] the way in from outside could not be saved', error);
      sendError(res, 500, 'internal_error', 'the address could not be saved');
      return;
    }
    const answer: SshOutsideResponse = { outside: endpoint };
    res.json(answer);
  });

  return router;
}
