import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../../src/auth/index.js';
import * as pairing from '../../../src/auth/pairing.js';
import { createConnectPushRouter, pushableBackendUrl, type ConnectPushDeps } from '../../../src/extensions/connect-push/router.js';
import { joiningSwitch, openRemoteControlStore, type RemoteControlStore } from '../../../src/remote-control/index.js';

// The switch is remote control's (a paired device adds another while it is on): its own file in this test's folder, off to start with.
const switches = new Map<string, Promise<RemoteControlStore>>();
function remoteSwitch(dir: string) {
  return joiningSwitch(() => {
    let store = switches.get(dir);
    if (!store) { store = openRemoteControlStore({ file: path.join(dir, 'remote-control.json'), earlier: async () => ({ tailnet: false, joining: false, unscopedLogins: 0 }), log: () => {} }); switches.set(dir, store); }
    return store;
  });
}
import { createModuleHost } from '../../../src/module-host/ports.js';

// The host's part in pushing a connection:
// a pairing code for a signed-in device, nothing sent anywhere. Against a
// throwaway state file and fake pairing codes.

const TOOL_TOKEN = 'connect-push-tool-token';
const PUBLIC = 'https://quasar.tail1.ts.net:8443';
let root: string;
let login: string;
let issued: number;
let codes: ConnectPushDeps['codes'] & { [K in keyof ConnectPushDeps['codes']]: ReturnType<typeof vi.fn> };
let publicUrl: string | undefined;
const host = createModuleHost();

function app() {
  const server = express();
  server.use(express.json());
  server.use('/connect-push', createConnectPushRouter({
    store: remoteSwitch(root),
    publicUrl: () => publicUrl,
    codes,
    ttlMs: 180_000,
    backendUrl: host.pairing.backendUrl,
    account: host.auth.account,
    pusher: host.auth.granter,
    requireLogin: host.auth.requireLogin,
    http: host.http,
  }));
  return server;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hestia-connect-push-'));
  login = `Bearer ${auth.issueSessionToken()}`;
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  issued = 0;
  publicUrl = PUBLIC;
  codes = {
    issue: vi.fn(() => `code-${++issued}`),
    status: vi.fn(() => ({ status: 'pending', expiresInMs: 1000 })),
    cancel: vi.fn(() => true),
    revoke: vi.fn(() => true),
    persistRevocations: vi.fn(async () => {}),
  } as typeof codes;
});
afterEach(async () => {
  auth.__setLocalToolTokenForTests(null);
  await rm(root, { recursive: true, force: true });
});

async function turnOn(server: express.Express) {
  await request(server).put('/connect-push').set('Authorization', login).send({ enabled: true }).expect(200);
}

describe('connect-push settings', () => {
  it('is off until turned on, and says the address other devices reach', async () => {
    const server = app();
    const res = await request(server).get('/connect-push').set('Authorization', login);
    expect(res.body).toEqual({ enabled: false, backendUrl: PUBLIC });
    await turnOn(server);
    expect((await request(server).get('/connect-push').set('Authorization', login)).body.enabled).toBe(true);
    expect(JSON.parse(await readFile(path.join(root, 'remote-control.json'), 'utf8'))).toEqual({ version: 1, on: true });
  });

  it('only the user’s login: not the local tool token a CLI holds', async () => {
    const res = await request(app()).put('/connect-push').set('Authorization', `Bearer ${TOOL_TOKEN}`).send({ enabled: true });
    expect(res.status).toBe(403);
  });

  it('only an address off this machine is one to push', () => {
    expect(pushableBackendUrl('https://quasar.tail1.ts.net/', host.pairing.backendUrl)).toBe('https://quasar.tail1.ts.net');
    expect(pushableBackendUrl('http://127.0.0.1:4791', host.pairing.backendUrl)).toBeNull();
    expect(pushableBackendUrl(undefined, host.pairing.backendUrl)).toBeNull();
  });
});

describe('POST /connect-push/code', () => {
  it('the code carries which login pushes, and that device’s name', async () => {
    const server = app();
    await turnOn(server);
    await request(server).post('/connect-push/code').set('Authorization', login).send({ device: 'iPhone · Hestia App' }).expect(200);
    expect(codes.issue).toHaveBeenCalledWith({ kind: 'push', session: expect.stringMatching(/^[0-9a-f]{64}$/), device: 'iPhone · Hestia App' });
  });

  it('turned off: refused, nothing issued', async () => {
    const res = await request(app()).post('/connect-push/code').set('Authorization', login);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('connect_push_off');
    expect(codes.issue).not.toHaveBeenCalled();
  });

  it('a local-only account’s login: refused', async () => {
    const server = app();
    await turnOn(server);
    const local = `Bearer ${auth.issueSessionToken({ username: 'local', localOnly: true })}`;
    const res = await request(server).post('/connect-push/code').set('Authorization', local);
    expect(res.body.code).toBe('connect_push_local_only');
  });

  it('no address to share: says so', async () => {
    const server = app();
    await turnOn(server);
    publicUrl = undefined;
    const res = await request(server).post('/connect-push/code').set('Authorization', login);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('connect_push_no_address');
  });

  it('gives a code with the address; asking again ends the one before, as does turning it off', async () => {
    const server = app();
    await turnOn(server);
    const first = await request(server).post('/connect-push/code').set('Authorization', login);
    expect(first.body).toEqual({ code: 'code-1', backendUrl: PUBLIC, expiresInMs: 180_000 });
    await request(server).post('/connect-push/code').set('Authorization', login).expect(200);
    expect(codes.cancel).toHaveBeenCalledWith('code-1');
    await request(server).put('/connect-push').set('Authorization', login).send({ enabled: false }).expect(200);
    expect(codes.cancel).toHaveBeenLastCalledWith('code-2');
  });
});

describe('a given code: status, cancel, revoke', () => {
  it('only for codes given out here, never hestia pair’s', async () => {
    const server = app();
    await turnOn(server);
    const res = await request(server).post('/connect-push/code/status').set('Authorization', login).send({ code: 'from-hestia-pair' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('connect_push_unknown_code');
    expect(codes.status).not.toHaveBeenCalled();
  });

  it('tells what became of it, and takes back the login it became', async () => {
    const server = app();
    await turnOn(server);
    const { code } = (await request(server).post('/connect-push/code').set('Authorization', login)).body as { code: string };
    codes.status.mockReturnValueOnce({ status: 'used', usedAt: 5, device: 'Pixel' });
    expect((await request(server).post('/connect-push/code/status').set('Authorization', login).send({ code })).body)
      .toEqual({ status: 'used', usedAt: 5, device: 'Pixel' });
    expect((await request(server).post('/connect-push/code/revoke').set('Authorization', login).send({ code })).body).toEqual({ ok: true, revoked: true });
    expect(codes.persistRevocations).toHaveBeenCalled();
    expect((await request(server).post('/connect-push/code/cancel').set('Authorization', login).send({ code })).body).toEqual({ ok: true, cancelled: true });
  });
});

describe('nothing leaves the host', () => {
  it('a code is only handed back to the login that asked: no other request is made', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const server = app();
    await turnOn(server);
    await request(server).post('/connect-push/code').set('Authorization', login).send({ device: 'iPhone' }).expect(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('not signed in: refused', async () => {
    // (In the app, requireAuth answers 401 before this; requireLogin refuses whatever gets past without a login.)
    const res = await request(app()).post('/connect-push/code');
    expect([401, 403]).toContain(res.status);
    expect(codes.issue).not.toHaveBeenCalled();
  });
});

describe('with the real pairing codes', () => {
  it('the code is one the other device trades for a login once, like hestia pair’s', async () => {
    codes = {
      issue: pairing.issuePairingCode, status: pairing.pairingStatus, cancel: pairing.cancelPairingCode,
      revoke: auth.revokePairing, persistRevocations: async () => {},
    } as typeof codes;
    const server = app();
    await turnOn(server);
    const { code } = (await request(server).post('/connect-push/code').set('Authorization', login)).body as { code: string };
    expect(auth.redeemPairingCode(code, 'Phone B')).toMatch(/^[0-9a-f]{64}$/);
    expect(auth.redeemPairingCode(code, 'Phone C')).toBeNull();
    expect((await request(server).post('/connect-push/code/status').set('Authorization', login).send({ code })).body)
      .toMatchObject({ status: 'used', device: 'Phone B' });
  });
});
