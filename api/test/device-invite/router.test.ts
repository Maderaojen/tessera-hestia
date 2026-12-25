import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../src/auth/index.js';
import * as pairing from '../../src/auth/pairing.js';
import { createDeviceInviteRouter, shareableBackendUrl, type DeviceInviteDeps } from '../../src/device-invite/router.js';
import { joiningSwitch, openRemoteControlStore, type RemoteControlStore } from '../../src/remote-control/index.js';

// The switch is remote control's (a paired device adds another while it is on): its own file in this test's folder, off to start with.
const switches = new Map<string, Promise<RemoteControlStore>>();
function remoteSwitch(dir: string) {
  return joiningSwitch(() => {
    let store = switches.get(dir);
    if (!store) { store = openRemoteControlStore({ file: path.join(dir, 'remote-control.json'), earlier: async () => ({ tailnet: false, joining: false, unscopedLogins: 0 }), log: () => {} }); switches.set(dir, store); }
    return store;
  });
}

// Sharing the connection from a logged-in device,
// against a throwaway state file and fake pairing codes.

const TOOL_TOKEN = 'device-invite-tool-token';
const PUBLIC = 'https://quasar.tail1.ts.net:8443';
let root: string;
let login: string;
let issued: number;
let codes: DeviceInviteDeps['codes'] & { [K in keyof DeviceInviteDeps['codes']]: ReturnType<typeof vi.fn> };
let publicUrl: string | undefined;

function app(openSsh?: DeviceInviteDeps['openSsh']) {
  const server = express();
  server.use(express.json());
  server.use('/device-invite', createDeviceInviteRouter({
    store: remoteSwitch(root),
    publicUrl: () => publicUrl,
    codes,
    ttlMs: 180_000,
    account: auth.sessionAccountForRequest,
    inviter: auth.granterForRequest,
    ...(openSsh ? { openSsh } : {}),
  }));
  return server;
}

// A stand-in for sshInvite.ts: the link it would put in the QR code, and the new device coming in by it.
function fakeSsh(result: 'open' | 'problem' | 'throws' = 'open') {
  let comeIn: (() => void) | null = null;
  const close = vi.fn();
  const cleanup = vi.fn(async () => {});
  const open = vi.fn<NonNullable<DeviceInviteDeps['openSsh']>>(async (_hint, _timeoutS, issue) => {
    if (result === 'problem') return { problem: { code: 'sshd_unreachable' as const, port: 22, remoteLoginSetting: false } };
    if (result === 'throws') throw new Error('EACCES /home/me/.ssh/secret-path');
    let settle!: (value: { kind: 'done'; pairingCode: string | null }) => void;
    const finished = new Promise<{ kind: 'done'; pairingCode: string | null }>((resolve) => { settle = resolve; });
    comeIn = () => settle({ kind: 'done', pairingCode: issue() });
    return { link: { version: 1, username: 'jen', addresses: ['ssh.example'], sshPort: 2222, hostKeyFingerprints: ['SHA256:x'], ed25519Seed: 's', listenerPort: 5, secret: 'k', commandName: 'hestia-dev', hestiaPort: 4792 }, finished, close, cleanup } as never;
  });
  return { open, close, cleanup, comeIn: () => comeIn!() };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hestia-device-invite-'));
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
  await request(server).put('/device-invite').set('Authorization', login).send({ enabled: true }).expect(200);
}

describe('device-invite settings', () => {
  it('is off until turned on, and says the address other devices reach', async () => {
    const server = app();
    const res = await request(server).get('/device-invite').set('Authorization', login);
    expect(res.body).toEqual({ enabled: false, backendUrl: PUBLIC });
    await turnOn(server);
    expect((await request(server).get('/device-invite').set('Authorization', login)).body.enabled).toBe(true);
    expect(JSON.parse(await readFile(path.join(root, 'remote-control.json'), 'utf8'))).toEqual({ version: 1, on: true });
  });

  it('only the user’s login: not the local tool token a CLI holds', async () => {
    const res = await request(app()).put('/device-invite').set('Authorization', `Bearer ${TOOL_TOKEN}`).send({ enabled: true });
    expect(res.status).toBe(403);
  });

  it('only an address off this machine is one to share', () => {
    expect(shareableBackendUrl('https://quasar.tail1.ts.net/')).toBe('https://quasar.tail1.ts.net');
    expect(shareableBackendUrl('http://127.0.0.1:4791')).toBeNull();
    expect(shareableBackendUrl(undefined)).toBeNull();
  });
});

describe('POST /device-invite/code', () => {
  it('the code carries which login invites, and that device’s name', async () => {
    const server = app();
    await turnOn(server);
    await request(server).post('/device-invite/code').set('Authorization', login).send({ device: 'iPhone · Hestia App' }).expect(200);
    expect(codes.issue).toHaveBeenCalledWith({ kind: 'invite', session: expect.stringMatching(/^[0-9a-f]{64}$/), device: 'iPhone · Hestia App' });
  });

  it('the host itself (a local login: the Mac app’s own pairing, the page `hestia web` opened) and a paired app both get one while remote control is on', async () => {
    const server = app();
    await turnOn(server);
    const hostItself = `Bearer ${auth.issueSessionToken(undefined, { scope: 'local', device: 'Mac · Hestia App' })}`;
    await request(server).post('/device-invite/code').set('Authorization', hostItself).send({}).expect(200);
    const paired = `Bearer ${auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPhone · Hestia App' })}`;
    await request(server).post('/device-invite/code').set('Authorization', paired).send({}).expect(200);
    expect(codes.issue).toHaveBeenCalledTimes(2);
  });

  it('turned off: refused, nothing issued', async () => {
    const res = await request(app()).post('/device-invite/code').set('Authorization', login);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('device_invite_off');
    expect(codes.issue).not.toHaveBeenCalled();
  });

  it('a local-only account’s login: refused', async () => {
    const server = app();
    await turnOn(server);
    const local = `Bearer ${auth.issueSessionToken({ username: 'local', localOnly: true })}`;
    const res = await request(server).post('/device-invite/code').set('Authorization', local);
    expect(res.body.code).toBe('device_invite_local_only');
  });

  it('no address to share: says so', async () => {
    const server = app();
    await turnOn(server);
    publicUrl = undefined;
    const res = await request(server).post('/device-invite/code').set('Authorization', login);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('device_invite_no_address');
  });

  it('gives a code with the address; asking again ends the one before, as does turning it off', async () => {
    const server = app();
    await turnOn(server);
    const first = await request(server).post('/device-invite/code').set('Authorization', login);
    expect(first.body).toEqual({ code: 'code-1', backendUrl: PUBLIC, expiresInMs: 180_000 });
    await request(server).post('/device-invite/code').set('Authorization', login).expect(200);
    expect(codes.cancel).toHaveBeenCalledWith('code-1');
    await request(server).put('/device-invite').set('Authorization', login).send({ enabled: false }).expect(200);
    expect(codes.cancel).toHaveBeenLastCalledWith('code-2');
  });
});

describe('a given code: status, cancel, revoke', () => {
  it('only for codes given out here, never hestia pair’s', async () => {
    const server = app();
    await turnOn(server);
    const res = await request(server).post('/device-invite/code/status').set('Authorization', login).send({ code: 'from-hestia-pair' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('device_invite_unknown_code');
    expect(codes.status).not.toHaveBeenCalled();
  });

  it('tells what became of it, and takes back the login it became', async () => {
    const server = app();
    await turnOn(server);
    const { code } = (await request(server).post('/device-invite/code').set('Authorization', login)).body as { code: string };
    codes.status.mockReturnValueOnce({ status: 'used', usedAt: 5, device: 'Pixel' });
    expect((await request(server).post('/device-invite/code/status').set('Authorization', login).send({ code })).body)
      .toEqual({ status: 'used', usedAt: 5, device: 'Pixel' });
    expect((await request(server).post('/device-invite/code/revoke').set('Authorization', login).send({ code })).body).toEqual({ ok: true, revoked: true });
    expect(codes.persistRevocations).toHaveBeenCalled();
    expect((await request(server).post('/device-invite/code/cancel').set('Authorization', login).send({ code })).body).toEqual({ ok: true, cancelled: true });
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
    const { code } = (await request(server).post('/device-invite/code').set('Authorization', login)).body as { code: string };
    expect(auth.redeemPairingCode(code, 'Phone B')).toMatch(/^[0-9a-f]{64}$/);
    expect(auth.redeemPairingCode(code, 'Phone C')).toBeNull();
    expect((await request(server).post('/device-invite/code/status').set('Authorization', login).send({ code })).body)
      .toMatchObject({ status: 'used', device: 'Phone B' });
  });
});

describe('the SSH half (connect-simplify.md phase 4)', () => {
  it('asked for: the code comes with a one-time SSH half, where the inviting device reaches sshd', async () => {
    const ssh = fakeSsh();
    const server = app(ssh.open);
    await turnOn(server);
    const res = await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: { addresses: ['ssh.example'], sshPort: 2222 } }).expect(200);
    expect(res.body).toMatchObject({ code: 'code-1', backendUrl: PUBLIC, ssh: { addresses: ['ssh.example'], sshPort: 2222 } });
    expect(ssh.open).toHaveBeenCalledWith({ addresses: ['ssh.example'], sshPort: 2222 }, 180, expect.any(Function));
  });

  it('no address off this machine: the SSH half alone is enough', async () => {
    publicUrl = undefined;
    const ssh = fakeSsh();
    const server = app(ssh.open);
    await turnOn(server);
    const res = await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: {} }).expect(200);
    expect(res.body.backendUrl).toBeNull();
    expect(res.body.ssh).not.toBeNull();
  });

  it('neither half: says why, and the code is taken back', async () => {
    publicUrl = undefined;
    const server = app(fakeSsh('problem').open);
    await turnOn(server);
    const res = await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: {} });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('device_invite_no_address');
    expect(res.body.message).toContain('sshd');
    expect(codes.cancel).toHaveBeenCalledWith('code-1');
  });

  it('no SSH half: why, as a code and in words; what failed inside stays on the host', async () => {
    const server = app(fakeSsh('problem').open);
    await turnOn(server);
    const res = await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: {} }).expect(200);
    expect(res.body).toMatchObject({ backendUrl: PUBLIC, ssh: null, sshProblemCode: 'sshd_unreachable' });
    expect(res.body.sshProblem).toContain('22');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = app(fakeSsh('throws').open);
    const thrown = await request(failing).post('/device-invite/code').set('Authorization', login).send({ ssh: {} }).expect(200);
    expect(thrown.body).toMatchObject({ ssh: null, sshProblemCode: 'unexpected' });
    expect(JSON.stringify(thrown.body)).not.toContain('secret-path');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('an app that doesn’t ask gets no SSH half, as before', async () => {
    const ssh = fakeSsh();
    const server = app(ssh.open);
    await turnOn(server);
    const res = await request(server).post('/device-invite/code').set('Authorization', login).send({}).expect(200);
    expect(res.body).toEqual({ code: 'code-1', backendUrl: PUBLIC, expiresInMs: 180_000 });
    expect(ssh.open).not.toHaveBeenCalled();
  });

  it('the new device in over SSH: the shown code’s status, and taking it back, follow the code it got', async () => {
    const ssh = fakeSsh();
    const server = app(ssh.open);
    await turnOn(server);
    await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: {} }).expect(200);
    ssh.comeIn();
    expect(codes.cancel).toHaveBeenCalledWith('code-1');
    codes.status.mockImplementation((code: string) => (code === 'code-2' ? { status: 'used', usedAt: 1, device: 'Pixel' } : { status: 'expired' }));
    const status = await request(server).post('/device-invite/code/status').set('Authorization', login).send({ code: 'code-1' }).expect(200);
    expect(status.body).toEqual({ status: 'used', usedAt: 1, device: 'Pixel' });
    await request(server).post('/device-invite/code/revoke').set('Authorization', login).send({ code: 'code-1' }).expect(200);
    expect(codes.revoke).toHaveBeenCalledWith('code-2');
  });

  it('turning it off, or asking again, closes the SSH half', async () => {
    const ssh = fakeSsh();
    const server = app(ssh.open);
    await turnOn(server);
    await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: {} }).expect(200);
    await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: {} }).expect(200);
    expect(ssh.close).toHaveBeenCalledTimes(1);
    await request(server).put('/device-invite').set('Authorization', login).send({ enabled: false }).expect(200);
    expect(ssh.close).toHaveBeenCalledTimes(2);
  });

  it('only host names for where sshd is', async () => {
    const server = app(fakeSsh().open);
    await turnOn(server);
    await request(server).post('/device-invite/code').set('Authorization', login).send({ ssh: { addresses: ['a b; rm'] } }).expect(400);
  });
});
