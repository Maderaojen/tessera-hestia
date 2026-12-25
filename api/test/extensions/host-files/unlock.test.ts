import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as auth from '../../../src/auth/index.js';
import { deviceUnlockMessage, HOST_FILE_UNLOCK_LIMITS, HOST_FILES_UNLOCK_CAPABILITY } from '../../../src/contract/hostFileUnlock.js';
import { createHostFilesModule } from '../../../src/extensions/host-files/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { useDeniedPathsInput } from '../../../src/denied-paths/index.js';
import { darwinPrivateData, linuxPrivateData } from '../../../src/host-platform/index.js';
import { createApp } from '../../../src/server.js';

// docs/specs/host-file-unlock.md 「合併前必須有的測試」 (the backend's):
// real files in a temporary home, real login tokens and the real password
// check; the sign-in lockout and the clock are the test's.

const TOOL_TOKEN = 'tool-token-for-unlock-tests';
const PASSWORD = 'correct horse';
const ORIGIN = 'https://hestia.example';
const KEY_BEGIN = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ');

let base: string;
let home: string;
let stateDir: string;
let work: string;
let clock: number;
let lockoutFailures: string[];
let app: ReturnType<typeof createApp>;
let login: string;
const savedEnv = { user: process.env.AUTH_USERNAME, hash: process.env.AUTH_PASSWORD_HASH };

const platformData = (dir: string) => (process.platform === 'darwin' ? darwinPrivateData(dir) : linuxPrivateData(dir));

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makeApp(): void {
  const host = createModuleHost();
  const module = createHostFilesModule({
    ...host,
    auth: { ...host.auth, lockout: { locked: () => false, failed: (source) => { lockoutFailures.push(source); } } },
  }, { stateDir, ensure: async () => {}, write: () => {}, now: () => clock });
  app = createApp({ modules: [module] });
}

const bearer = (token: string) => `Bearer ${token}`;
const q = (target: string) => `path=${encodeURIComponent(target)}`;
const read = (target: string, token = login) => request(app).get(`/api/host-files/content?${q(target)}`).set('Authorization', token);
const list = (target: string, token = login) => request(app).get(`/api/host-files/list?${q(target)}`).set('Authorization', token);
const post = (route: string, body: object, token = login) => request(app).post(`/api/host-files/unlock${route}`).set('Authorization', token).send(body);

async function challenge(target: string | null, token = login): Promise<string> {
  const res = await post('/challenge', target === null ? { purpose: 'register' } : { purpose: 'unlock', path: target }, token);
  expect(res.status).toBe(200);
  return res.body.challenge as string;
}

const spki = (key: KeyObject) => key.export({ type: 'spki', format: 'der' }).toString('base64url');
const deviceSign = (privateKey: KeyObject, value: string) => sign('sha256', Buffer.from(deviceUnlockMessage(value)), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');

async function registerDevice(token = login): Promise<{ id: string; privateKey: KeyObject }> {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const value = await challenge(null, token);
  const res = await post('/keys', { kind: 'device', challenge: value, password: PASSWORD, publicKey: spki(publicKey), signature: deviceSign(privateKey, value) }, token);
  expect(res.status).toBe(201);
  return { id: res.body.id as string, privateKey };
}

async function unlockWithDevice(target: string, device: { id: string; privateKey: KeyObject }, token = login) {
  const value = await challenge(target, token);
  return post('', { method: 'device', challenge: value, keyId: device.id, signature: deviceSign(device.privateKey, value) }, token);
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-unlock-')));
  home = path.join(base, 'home');
  stateDir = path.join(base, 'state');
  work = path.join(home, 'work');
  write(path.join(home, '.ssh/config'), 'Host x\n');
  write(path.join(home, '.ssh/id_ed25519'), `${KEY_BEGIN}\nx\n`);
  write(path.join(work, 'notes.md'), '# notes\n');
  write(path.join(work, '.env'), 'SECRET=1');
  write(path.join(work, 'deploy'), `${KEY_BEGIN}\nabc\n`);
  write(path.join(home, '.config/madera/keys/x.p12'), 'p12');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.AUTH_USERNAME = 'owner';
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword(PASSWORD);
  useDeniedPathsInput({ home, accountHomes: [], privateData: platformData(home), maderaHome: path.join(home, '.config/madera') });
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  clock = Date.parse('2026-11-13T10:00:00Z');
  lockoutFailures = [];
  rmSync(stateDir, { recursive: true, force: true });
  login = bearer(auth.issueSessionToken(undefined, { device: 'iPhone' }));
  makeApp();
});

afterEach(() => {
  auth.__setLocalToolTokenForTests(null);
  useDeniedPathsInput(null);
  process.env.AUTH_USERNAME = savedEnv.user;
  process.env.AUTH_PASSWORD_HASH = savedEnv.hash;
});

describe('who and what', () => {
  it('lists the capability', async () => {
    const res = await request(app).get('/api/meta').set('Authorization', login);
    expect(res.body.capabilities).toContain(HOST_FILES_UNLOCK_CAPABILITY);
  });

  it('the local tool token can neither ask nor unlock', async () => {
    for (const route of ['/challenge', '']) {
      const res = await request(app).post(`/api/host-files/unlock${route}`).set('X-Hestia-Token', TOOL_TOKEN).send({ purpose: 'unlock', path: path.join(home, '.ssh/config') });
      expect([res.status, res.body.code]).toEqual([403, 'login_required']);
    }
  });

  it('a path that isn\'t locked: 409 unlock_not_needed', async () => {
    const res = await post('/challenge', { purpose: 'unlock', path: path.join(work, 'notes.md') });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('unlock_not_needed');
  });

  it('the always-blocked tier gets no challenge: path_forbidden, not lockable', async () => {
    const res = await post('/challenge', { purpose: 'unlock', path: path.join(home, '.config/madera/keys/x.p12') });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_forbidden');
    expect(res.body.params?.lockable).toBeUndefined();
  });

  it('a symlink to the always-blocked tier, or through a folder that is one: no challenge, not lockable', async () => {
    symlinkSync(path.join(home, '.config/madera/keys/x.p12'), path.join(work, 'always-link'));
    symlinkSync(path.join(home, '.config/madera/keys'), path.join(work, 'always-folder-link'));
    for (const target of [path.join(work, 'always-link'), path.join(work, 'always-folder-link/x.p12')]) {
      const res = await post('/challenge', { purpose: 'unlock', path: target });
      expect([target, res.status, res.body.code, res.body.params]).toEqual([target, 403, 'path_forbidden', { reason: 'denied' }]);
    }
  });

  it('a symlink to a locked file, or through a folder that is one, is locked like it: a challenge, and no read without a grant', async () => {
    symlinkSync(path.join(home, '.ssh/config'), path.join(work, 'locked-link'));
    symlinkSync(path.join(home, '.ssh'), path.join(work, 'locked-folder-link'));
    for (const target of [path.join(work, 'locked-link'), path.join(work, 'locked-folder-link/config')]) {
      expect((await post('/challenge', { purpose: 'unlock', path: target })).body.kind).toBe('file');
      expect([target, (await read(target)).status]).toEqual([target, 403]);
    }
  });

  it('a path with ..: 400 invalid_request', async () => {
    const res = await post('/challenge', { purpose: 'unlock', path: `${work}/../.ssh/config` });
    expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
  });

  it('a locked file says which kind it is', async () => {
    const res = await post('/challenge', { purpose: 'unlock', path: path.join(home, '.ssh') });
    expect(res.body.kind).toBe('dir');
  });
});

describe('the password', () => {
  it('unlocks one file for a while; it locks again after', async () => {
    const target = path.join(home, '.ssh/config');
    expect((await read(target)).status).toBe(403);
    const value = await challenge(target);
    const granted = await post('', { method: 'password', challenge: value, password: PASSWORD });
    expect(granted.status).toBe(200);
    expect(granted.body).toMatchObject({ path: target, kind: 'file', method: 'password', device: 'iPhone', mine: true });
    expect((await read(target)).body.text).toBe('Host x\n');
    // Only that file.
    expect((await read(path.join(home, '.ssh/id_ed25519'))).status).toBe(403);
    clock += 5 * 60_000;
    expect((await read(target)).status).toBe(403);
  });

  it('a wrong one: 403 unlock_failed (password), counted in the sign-in lockout too', async () => {
    const value = await challenge(path.join(home, '.ssh/config'));
    const res = await post('', { method: 'password', challenge: value, password: 'nope' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'unlock_failed', params: { reason: 'password' } });
    expect(lockoutFailures).toHaveLength(1);
  });

  it('after five failures: 429 rate_limited, even with the right password, until the window passes', async () => {
    const target = path.join(home, '.ssh/config');
    for (let index = 0; index < HOST_FILE_UNLOCK_LIMITS.failures; index += 1) {
      const value = await challenge(target);
      expect((await post('', { method: 'password', challenge: value, password: 'nope' })).status).toBe(403);
    }
    const value = await challenge(target);
    const res = await post('', { method: 'password', challenge: value, password: PASSWORD });
    expect(res.status).toBe(429);
    expect(res.body.params.retryAfter).toBeDefined();
    clock += HOST_FILE_UNLOCK_LIMITS.failureWindowMs;
    const again = await challenge(target);
    expect((await post('', { method: 'password', challenge: again, password: PASSWORD })).status).toBe(200);
  });
});

describe('the challenge', () => {
  it('is good once: the same answer again is refused (replay)', async () => {
    const target = path.join(home, '.ssh/config');
    const value = await challenge(target);
    expect((await post('', { method: 'password', challenge: value, password: PASSWORD })).status).toBe(200);
    const again = await post('', { method: 'password', challenge: value, password: PASSWORD });
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('unlock_challenge_invalid');
  });

  it('expires', async () => {
    const value = await challenge(path.join(home, '.ssh/config'));
    clock += HOST_FILE_UNLOCK_LIMITS.challengeTtlMs;
    expect((await post('', { method: 'password', challenge: value, password: PASSWORD })).body.code).toBe('unlock_challenge_invalid');
  });

  it('is this login\'s: another login can\'t answer it', async () => {
    const value = await challenge(path.join(home, '.ssh/config'));
    const other = bearer(auth.issueSessionToken());
    expect((await post('', { method: 'password', challenge: value, password: PASSWORD }, other)).body.code).toBe('unlock_challenge_invalid');
  });

  it('a register challenge doesn\'t unlock', async () => {
    const value = await challenge(null);
    expect((await post('', { method: 'password', challenge: value, password: PASSWORD })).body.code).toBe('unlock_challenge_invalid');
  });
});

describe('a device key', () => {
  it('registering needs the password', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const value = await challenge(null);
    const res = await post('/keys', { kind: 'device', challenge: value, password: 'nope', publicKey: spki(publicKey), signature: deviceSign(privateKey, value) });
    expect(res.status).toBe(403);
    expect(res.body.params.reason).toBe('password');
    expect((await request(app).get('/api/host-files/unlock').set('Authorization', login)).body.keys).toEqual([]);
  });

  it('registering needs the key\'s own signature over the challenge', async () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const value = await challenge(null);
    const res = await post('/keys', { kind: 'device', challenge: value, password: PASSWORD, publicKey: spki(publicKey), signature: deviceSign(other.privateKey, value) });
    expect(res.body.params.reason).toBe('signature');
  });

  it('unlocks with its signature; another key\'s signature fails', async () => {
    const device = await registerDevice();
    const target = path.join(home, '.ssh/config');
    const forged = { id: device.id, privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey };
    const bad = await unlockWithDevice(target, forged);
    expect(bad.body).toMatchObject({ code: 'unlock_failed', params: { reason: 'signature' } });
    const good = await unlockWithDevice(target, device);
    expect(good.status).toBe(200);
    expect(good.body.method).toBe('device');
    expect((await read(target)).status).toBe(200);
  });

  it('a removed key no longer unlocks (key_unknown)', async () => {
    const device = await registerDevice();
    expect((await request(app).delete(`/api/host-files/unlock/keys/${device.id}`).set('Authorization', login)).status).toBe(204);
    expect((await unlockWithDevice(path.join(home, '.ssh/config'), device)).body.params.reason).toBe('key_unknown');
  });

  it('the key belongs to the host\'s user: a new login on the same device uses it', async () => {
    const device = await registerDevice();
    const again = bearer(auth.issueSessionToken());
    expect((await unlockWithDevice(path.join(home, '.ssh/config'), device, again)).status).toBe(200);
  });
});

describe('a passkey', () => {
  const rpIdHash = createHash('sha256').update('hestia.example').digest();
  const clientData = (type: string, value: string, origin = ORIGIN) => Buffer.from(JSON.stringify({ type, challenge: value, origin })).toString('base64url');
  function assertion(privateKey: KeyObject, value: string, options: { flags?: number; count?: number; origin?: string } = {}) {
    const authData = Buffer.alloc(37);
    rpIdHash.copy(authData, 0);
    authData[32] = options.flags ?? 0x05;
    authData.writeUInt32BE(options.count ?? 0, 33);
    const client = clientData('webauthn.get', value, options.origin);
    const signed = Buffer.concat([authData, createHash('sha256').update(Buffer.from(client, 'base64url')).digest()]);
    return { authenticatorData: authData.toString('base64url'), clientDataJSON: client, signature: sign('sha256', signed, { key: privateKey, dsaEncoding: 'der' }).toString('base64url') };
  }
  async function registerPasskey() {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const value = await challenge(null);
    const res = await post('/keys', { kind: 'passkey', challenge: value, password: PASSWORD, credentialId: 'cred-1', publicKey: spki(publicKey), algorithm: -7, clientDataJSON: clientData('webauthn.create', value) });
    expect(res.status).toBe(201);
    return privateKey;
  }

  it('unlocks with a verified assertion', async () => {
    const privateKey = await registerPasskey();
    const target = path.join(home, '.ssh/config');
    const value = await challenge(target);
    const res = await post('', { method: 'passkey', challenge: value, credentialId: 'cred-1', ...assertion(privateKey, value) });
    expect(res.status).toBe(200);
    expect((await read(target)).status).toBe(200);
  });

  it('refuses another origin, no user verification, or a sign count that didn\'t go up', async () => {
    const privateKey = await registerPasskey();
    const target = path.join(home, '.ssh/config');
    for (const options of [{ origin: 'https://evil.example' }, { flags: 0x01 }]) {
      const value = await challenge(target);
      const res = await post('', { method: 'passkey', challenge: value, credentialId: 'cred-1', ...assertion(privateKey, value, options) });
      expect(res.body.params?.reason).toBe('signature');
    }
    const first = await challenge(target);
    expect((await post('', { method: 'passkey', challenge: first, credentialId: 'cred-1', ...assertion(privateKey, first, { count: 7 }) })).status).toBe(200);
    const second = await challenge(target);
    expect((await post('', { method: 'passkey', challenge: second, credentialId: 'cred-1', ...assertion(privateKey, second, { count: 7 }) })).body.params?.reason).toBe('signature');
  });
});

describe('the grant', () => {
  async function unlockByPassword(target: string, token = login) {
    const value = await challenge(target, token);
    return post('', { method: 'password', challenge: value, password: PASSWORD }, token);
  }

  it('is this login\'s only', async () => {
    const target = path.join(home, '.ssh/config');
    await unlockByPassword(target);
    const other = bearer(auth.issueSessionToken());
    expect((await read(target, other)).status).toBe(403);
  });

  it('is for that very file: swapped for another (a new inode at the path) it no longer opens', async () => {
    const target = path.join(home, '.ssh/config');
    await unlockByPassword(target);
    write(path.join(home, '.ssh/config.new'), 'Host swapped\n');
    renameSync(path.join(home, '.ssh/config.new'), target);
    const res = await read(target);
    expect(res.status).toBe(403);
    expect(res.body.params?.lockable).toBe('true');
  });

  it('a folder\'s lists that level only; what is in it stays locked', async () => {
    const folder = path.join(home, '.ssh');
    expect((await list(folder)).status).toBe(403);
    expect((await unlockByPassword(folder)).body.kind).toBe('dir');
    const listing = await list(folder);
    expect(listing.status).toBe(200);
    expect(listing.body.entries.map((entry: { name: string }) => entry.name).sort()).toEqual(['config', 'id_ed25519']);
    expect((await read(path.join(folder, 'config'))).status).toBe(403);
  });

  it('opens a likely secret by name and a file opening like a private key', async () => {
    for (const target of [path.join(work, '.env'), path.join(work, 'deploy')]) {
      expect((await read(target)).status).toBe(403);
      expect((await unlockByPassword(target)).status).toBe(200);
      expect((await read(target)).status).toBe(200);
    }
  });

  it('relocking (one, or all) closes it at once, and each is recorded', async () => {
    const target = path.join(home, '.ssh/config');
    const grant = await unlockByPassword(target);
    expect((await request(app).delete(`/api/host-files/unlock/grants/${grant.body.id}`).set('Authorization', login)).status).toBe(204);
    expect((await read(target)).status).toBe(403);
    await unlockByPassword(target);
    expect((await request(app).delete('/api/host-files/unlock/grants').set('Authorization', login)).status).toBe(204);
    expect((await read(target)).status).toBe(403);
    const state = await request(app).get('/api/host-files/unlock').set('Authorization', login);
    expect(state.body.grants).toEqual([]);
    expect(state.body.recent.map((record: { event: string }) => record.event)).toEqual(['relocked', 'unlocked', 'relocked', 'unlocked']);
    expect(state.body.recent[0]).toMatchObject({ path: target, method: 'password', device: 'iPhone' });
  });

  it('lasts as long as the setting says', async () => {
    expect((await request(app).put('/api/host-files/unlock/settings').set('Authorization', login).send({ minutes: 1 })).body.minutes).toBe(1);
    expect((await request(app).put('/api/host-files/unlock/settings').set('Authorization', login).send({ minutes: 7 })).status).toBe(400);
    const target = path.join(home, '.ssh/config');
    await unlockByPassword(target);
    clock += 59_000;
    expect((await read(target)).status).toBe(200);
    clock += 1000;
    expect((await read(target)).status).toBe(403);
  });

  it('never lets a folder be made: inside an unlocked folder a new one is still refused', async () => {
    const folder = path.join(home, '.ssh');
    expect((await unlockByPassword(folder)).status).toBe(200);
    const res = await request(app).post('/api/host-files/folders').set('Authorization', login).send({ parent: folder, name: 'new' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('path_forbidden');
  });

  it('a failed unlock is recorded with its path', async () => {
    const target = path.join(home, '.ssh/config');
    const value = await challenge(target);
    await post('', { method: 'password', challenge: value, password: 'nope' });
    const state = await request(app).get('/api/host-files/unlock').set('Authorization', login);
    expect(state.body.recent[0]).toMatchObject({ event: 'failed', path: target, method: 'password' });
  });
});
