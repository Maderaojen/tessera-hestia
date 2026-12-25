import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  HOST_FILE_UNLOCK_LIMITS, HOST_FILE_UNLOCK_MINUTE_CHOICES,
  type HostFileUnlockChallenge, type HostFileUnlockFailure, type HostFileUnlockGrant, type HostFileUnlockKey,
  type HostFileUnlockMethod, type HostFileUnlockMinutes, type HostFileUnlockState,
} from '../../../contract/hostFileUnlock.js';
import { t, type MessageKey } from '../../../i18n/index.js';
import type { ModuleHost } from '../../../module-host/types.js';
import { requestedPath } from '../paths.js';
import { HostFileError, HostFileFailure, type HostFilesReader } from '../reader.js';
import { createUnlockChallenges, createUnlockFailures, type UnlockGrant, type UnlockGrants } from './grants.js';
import { keyFitsAlgorithm, parseClientData, publicKeyFrom, rpIdOfOrigin, verifyDeviceSignature, verifyPasskeyAssertion, isDeviceKey } from './proofs.js';
import type { StoredKey, UnlockStore } from './store.js';

// /api/host-files/unlock (docs/specs/host-file-unlock.md 「契約」): the
// user's own login only (the host-files router's requireLogin runs first),
// every answer `private, no-store`. A challenge is bound to the login, its
// purpose and its path, and taken (gone) by the first try at it; the path
// is resolved again when the grant is made. Failures count per login, and
// a wrong password counts in the sign-in lockout too.

export type UnlockRouterDeps = {
  reader: Pick<HostFilesReader, 'lockTarget'>;
  store: UnlockStore;
  grants: UnlockGrants;
  now: () => number;
  host: { auth: Pick<ModuleHost['auth'], 'granter' | 'verifyPassword' | 'source' | 'lockout'>; http: ModuleHost['http']; files: Pick<ModuleHost['files'], 'pendingFolder'> };
};

const b64 = z.string().min(1).max(8192).regex(/^[A-Za-z0-9_-]+$/);
const password = z.string().min(1).max(1024);
const challengeBody = z.discriminatedUnion('purpose', [
  z.object({ purpose: z.literal('unlock'), path: z.string() }),
  z.object({ purpose: z.literal('register') }),
]);
const registerBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('passkey'), challenge: b64, password, credentialId: b64, publicKey: b64, algorithm: z.number().int(), clientDataJSON: b64 }),
  z.object({ kind: z.literal('device'), challenge: b64, password, publicKey: b64, signature: b64 }),
]);
const unlockBody = z.discriminatedUnion('method', [
  z.object({ method: z.literal('passkey'), challenge: b64, credentialId: b64, authenticatorData: b64, clientDataJSON: b64, signature: b64 }),
  z.object({ method: z.literal('device'), challenge: b64, keyId: z.string().min(1).max(64), signature: b64 }),
  z.object({ method: z.literal('password'), challenge: b64, password }),
]);
const FAILURE_TEXT = {
  password: 'hostFiles.unlock.failed.password',
  signature: 'hostFiles.unlock.failed.signature',
  key_unknown: 'hostFiles.unlock.failed.keyUnknown',
} as const satisfies Record<HostFileUnlockFailure, MessageKey>;
const settingsBody = z.object({ minutes: z.number().refine((value) => (HOST_FILE_UNLOCK_MINUTE_CHOICES as readonly number[]).includes(value)) });

export function createUnlockRouter(deps: UnlockRouterDeps): Router {
  const { store, grants, now } = deps;
  const { sendError } = deps.host.http;
  const challenges = createUnlockChallenges(now);
  const failures = createUnlockFailures(now);
  const router = Router();

  const who = (req: Request) => deps.host.auth.granter(req);
  const keyView = (key: StoredKey, login: string): HostFileUnlockKey => ({
    id: key.id, kind: key.kind, name: key.name, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt, mine: key.createdBy === login,
    ...(key.credentialId ? { credentialId: key.credentialId } : {}),
  });
  const grantView = (grant: UnlockGrant, login: string): HostFileUnlockGrant => ({
    id: grant.id, path: grant.path, kind: grant.kind, expiresAt: new Date(grant.expiresAt).toISOString(), method: grant.method, device: grant.device, mine: grant.login === login,
  });

  // The login, or answered (no login: the local tool token never gets here past requireLogin, but a test host might).
  function loginOf(req: Request, res: Response): { session: string; device: string | null } | null {
    const login = who(req);
    if (!login) sendError(res, 403, 'login_required', 'login required');
    return login;
  }
  // Too many failures: answered 429.
  function limited(res: Response, login: string): boolean {
    const wait = failures.wait(login);
    if (wait === null) return false;
    res.setHeader('Retry-After', String(wait));
    sendError(res, 429, 'rate_limited', t('hostFiles.error.rateLimited'), { retryAfter: String(wait) });
    return true;
  }
  function fail(res: Response, login: string, reason: HostFileUnlockFailure): void {
    failures.failed(login);
    sendError(res, 403, 'unlock_failed', t(FAILURE_TEXT[reason]), { reason });
  }
  function refuse(res: Response, error: unknown): void {
    if (error instanceof HostFileError) {
      sendError(res, error.status, error.code, error.message, error.params);
      return;
    }
    const pending = deps.host.files.pendingFolder(error);
    if (pending !== null) {
      sendError(res, 503, 'path_permission_pending', (error as Error).message, { folder: pending });
      return;
    }
    console.error(`[host-files] host_files.unlock_failed code=${error instanceof HostFileFailure ? error.code : (error as NodeJS.ErrnoException)?.code ?? 'unknown'}`);
    sendError(res, 500, 'internal_error', 'internal server error');
  }

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/', async (req, res) => {
    const login = loginOf(req, res);
    if (!login) return;
    const state: HostFileUnlockState = {
      minutes: await store.minutes(),
      minuteChoices: HOST_FILE_UNLOCK_MINUTE_CHOICES,
      keys: (await store.keys()).map((key) => keyView(key, login.session)),
      grants: grants.list().map((grant) => grantView(grant, login.session)),
      recent: await store.recent(),
    };
    res.json(state);
  });

  router.put('/settings', async (req, res) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', `minutes is one of ${HOST_FILE_UNLOCK_MINUTE_CHOICES.join(', ')}`);
      return;
    }
    res.json({ minutes: await store.setMinutes(parsed.data.minutes as HostFileUnlockMinutes) });
  });

  router.post('/challenge', async (req, res) => {
    const login = loginOf(req, res);
    if (!login) return;
    const parsed = challengeBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'purpose is unlock (with path) or register');
      return;
    }
    let kind: 'file' | 'dir' | undefined;
    let target: string | null = null;
    if (parsed.data.purpose === 'unlock') {
      target = requestedPath(parsed.data.path);
      if (!target) {
        sendError(res, 400, 'invalid_request', t('hostFiles.error.invalidPath'));
        return;
      }
      try {
        const lock = await deps.reader.lockTarget(target);
        if (!lock) {
          sendError(res, 409, 'unlock_not_needed', t('hostFiles.unlock.notNeeded'));
          return;
        }
        kind = lock.kind;
      } catch (error) {
        refuse(res, error);
        return;
      }
    }
    const issued = challenges.issue(login.session, parsed.data.purpose, target);
    if ('retryAfter' in issued) {
      res.setHeader('Retry-After', String(issued.retryAfter));
      sendError(res, 429, 'rate_limited', t('hostFiles.error.rateLimited'), { retryAfter: String(issued.retryAfter) });
      return;
    }
    const body: HostFileUnlockChallenge = {
      challenge: issued.challenge,
      expiresAt: new Date(issued.expiresAt).toISOString(),
      ...(kind ? { kind } : {}),
      keys: (await store.keys()).map((key) => ({ id: key.id, kind: key.kind, ...(key.credentialId ? { credentialId: key.credentialId } : {}) })),
    };
    res.json(body);
  });

  // The password, for registering and for unlocking by it: a wrong one
  // counts here and in the sign-in lockout (so this is no way around it).
  async function passwordHolds(req: Request, login: string, given: string): Promise<boolean> {
    const source = deps.host.auth.source(req);
    if (deps.host.auth.lockout.locked(source)) return false;
    const ok = await deps.host.auth.verifyPassword(req, given);
    if (!ok) deps.host.auth.lockout.failed(source);
    return ok;
  }

  router.post('/keys', async (req, res) => {
    const login = loginOf(req, res);
    if (!login || limited(res, login.session)) return;
    const parsed = registerBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'a passkey or a device key, with the challenge and the password');
      return;
    }
    const body = parsed.data;
    const challenge = challenges.take(login.session, body.challenge);
    if (!challenge || challenge.purpose !== 'register') {
      failures.failed(login.session);
      sendError(res, 400, 'unlock_challenge_invalid', t('hostFiles.unlock.challengeInvalid'));
      return;
    }
    if (!(await passwordHolds(req, login.session, body.password))) {
      fail(res, login.session, 'password');
      void store.record('failed', { method: 'password', device: login.device });
      return;
    }
    const key = publicKeyFrom(body.publicKey);
    let stored: StoredKey;
    const base = {
      id: randomBytes(12).toString('base64url'), name: login.device ?? '', publicKey: body.publicKey,
      createdAt: new Date(now()).toISOString(), lastUsedAt: null, createdBy: login.session,
    };
    if (body.kind === 'device') {
      if (!key || !isDeviceKey(key) || !verifyDeviceSignature(key, challenge.challenge, body.signature)) {
        fail(res, login.session, 'signature');
        return;
      }
      stored = { ...base, kind: 'device', algorithm: -7 };
    } else {
      const client = parseClientData(body.clientDataJSON);
      const rpId = client ? rpIdOfOrigin(client.origin) : null;
      if (!key || !keyFitsAlgorithm(key, body.algorithm) || !client || client.type !== 'webauthn.create' || client.challenge !== challenge.challenge || !rpId) {
        fail(res, login.session, 'signature');
        return;
      }
      stored = { ...base, kind: 'passkey', algorithm: body.algorithm, credentialId: body.credentialId, rpId, origin: client.origin, signCount: 0 };
    }
    const existing = await store.keys();
    if (existing.length >= HOST_FILE_UNLOCK_LIMITS.keysPerAccount) {
      sendError(res, 409, 'invalid_request', `at most ${HOST_FILE_UNLOCK_LIMITS.keysPerAccount} keys`);
      return;
    }
    // The same passkey set up again replaces the old record.
    for (const old of existing) if (stored.credentialId && old.credentialId === stored.credentialId) await store.removeKey(old.id);
    await store.addKey(stored);
    void store.record('key_added', { method: stored.kind, device: login.device });
    res.status(201).json(keyView(stored, login.session));
  });

  router.delete('/keys/:id', async (req, res) => {
    const login = loginOf(req, res);
    if (!login) return;
    const removed = await store.removeKey(String(req.params.id));
    if (!removed) {
      sendError(res, 404, 'not_found', 'no such key');
      return;
    }
    void store.record('key_removed', { method: removed.kind, device: removed.name || null });
    res.status(204).end();
  });

  router.post('/', async (req, res) => {
    const login = loginOf(req, res);
    if (!login || limited(res, login.session)) return;
    const parsed = unlockBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'a challenge and a passkey, device or password proof');
      return;
    }
    const body = parsed.data;
    const challenge = challenges.take(login.session, body.challenge);
    if (!challenge || challenge.purpose !== 'unlock' || !challenge.path) {
      failures.failed(login.session);
      sendError(res, 400, 'unlock_challenge_invalid', t('hostFiles.unlock.challengeInvalid'));
      return;
    }
    const target = challenge.path;
    const method: HostFileUnlockMethod = body.method;
    const failed = (reason: HostFileUnlockFailure) => {
      fail(res, login.session, reason);
      void store.record('failed', { path: target, method, device: login.device });
    };
    if (body.method === 'password') {
      if (!(await passwordHolds(req, login.session, body.password))) {
        failed('password');
        return;
      }
    } else {
      const keys = await store.keys();
      const key = body.method === 'device'
        ? keys.find((entry) => entry.kind === 'device' && entry.id === body.keyId)
        : keys.find((entry) => entry.kind === 'passkey' && entry.credentialId === body.credentialId);
      const publicKey = key ? publicKeyFrom(key.publicKey) : null;
      if (!key || !publicKey) {
        failed('key_unknown');
        return;
      }
      if (body.method === 'device') {
        if (!verifyDeviceSignature(publicKey, challenge.challenge, body.signature)) {
          failed('signature');
          return;
        }
        await store.updateKey(key.id, { lastUsedAt: new Date(now()).toISOString() });
      } else {
        const count = verifyPasskeyAssertion(
          { publicKey, algorithm: key.algorithm, rpId: key.rpId ?? '', origin: key.origin ?? '', signCount: key.signCount ?? 0 },
          challenge.challenge,
          body,
        );
        if (count === null) {
          failed('signature');
          return;
        }
        await store.updateKey(key.id, { lastUsedAt: new Date(now()).toISOString(), signCount: count });
      }
    }
    // Resolved again now: the grant is for what the path is at this moment.
    let lock;
    try {
      lock = await deps.reader.lockTarget(target);
    } catch (error) {
      refuse(res, error);
      return;
    }
    if (!lock) {
      sendError(res, 409, 'unlock_not_needed', t('hostFiles.unlock.notNeeded'));
      return;
    }
    const minutes = await store.minutes();
    const grant = grants.add({
      login: login.session, path: target, real: lock.real, dev: lock.dev, ino: lock.ino, kind: lock.kind,
      expiresAt: now() + minutes * 60_000, method, device: login.device,
    });
    void store.record('unlocked', { path: target, method, device: login.device });
    res.json(grantView(grant, login.session));
  });

  router.delete('/grants/:id', async (req, res) => {
    const login = loginOf(req, res);
    if (!login) return;
    const removed = grants.remove(String(req.params.id));
    if (!removed) {
      sendError(res, 404, 'not_found', 'no such grant');
      return;
    }
    await store.record('relocked', { path: removed.path, method: removed.method, device: login.device });
    res.status(204).end();
  });

  router.delete('/grants', async (req, res) => {
    const login = loginOf(req, res);
    if (!login) return;
    for (const removed of grants.clear()) await store.record('relocked', { path: removed.path, method: removed.method, device: login.device });
    res.status(204).end();
  });

  return router;
}
