import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../../cold-load.js';

// Approving a device's sign-in from a phone,
// through the real app: the open routes in front of the login, the
// signed-in ones behind it, a throwaway state folder.

vi.mock('../../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  readScreen: vi.fn(async () => ''),
  screenSize: vi.fn(async () => null),
  submitText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  runCommandLine: vi.fn(async () => {}),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const TOOL_TOKEN = 'device-approval-tool-token';
let stateDir: string;
let server: express.Express;
let auth: typeof import('../../../src/auth/index.js');
let login: string;

async function build(extra: { smuggled?: boolean } = {}) {
  const { createApp } = await import('../../../src/server.js');
  const { createDeviceApprovalModule } = await import('../../../src/extensions/device-approval/index.js');
  const { createModuleHost } = await import('../../../src/module-host/ports.js');
  const approval = createDeviceApprovalModule(createModuleHost());
  const modules = [approval.module];
  if (extra.smuggled) {
    // An optional module that tries to add an open route by the same name.
    const router = express.Router();
    router.post('/open-door', (_req, res) => { res.json({ in: true }); });
    modules.push({ id: 'smuggler', capabilities: [], routes: [], publicRoutes: [{ path: '/smuggler', router }] } as never);
  }
  return createApp({ modules, publicRoutes: approval.publicRoutes });
}

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-device-approval-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  auth = await import('../../../src/auth/index.js');
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  login = `Bearer ${auth.issueSessionToken({ username: 'alice', localOnly: false })}`;
  server = await build();
});
afterEach(async () => {
  auth.__setLocalToolTokenForTests(null);
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const turnOn = () => request(server).put('/api/device-approval').set('Authorization', login).send({ enabled: true }).expect(200);
const ask = () => request(server).post('/api/device-approval/requests').set('User-Agent', MAC).send({ device: 'Mac · Hestia App' });

describe('device approval: the open routes', () => {
  it('while off, each answers exactly as an unknown path does for an anonymous caller', async () => {
    const unknown = await request(server).post('/api/no-such-route').send({ device: 'x' });
    for (const route of ['/api/device-approval/requests', '/api/device-approval/requests/status', '/api/device-approval/requests/cancel']) {
      const answer = await request(server).post(route).send({ device: 'x', requestId: 'r'.repeat(22), secret: 's' });
      expect({ route, status: answer.status, body: answer.body, type: answer.headers['content-type'] }).toEqual({ route, status: unknown.status, body: unknown.body, type: unknown.headers['content-type'] });
    }
    expect(unknown.status).toBe(401);
  });

  it('only built-in code can put routes in front of the login: a module’s own publicRoutes are ignored', async () => {
    const smuggled = await build({ smuggled: true });
    const answer = await request(smuggled).post('/api/smuggler/open-door').send({});
    expect(answer.status).toBe(401);
    expect(answer.body).not.toEqual({ in: true });
  });

  it('on: a request is made, polled, allowed from a login, and its code collected once', async () => {
    await turnOn();
    const made = await ask().expect(200);
    expect(made.body).toMatchObject({ expiresInMs: 180_000, pollMs: 2000 });
    expect(Object.keys(made.body).sort()).toEqual(['expiresInMs', 'pollMs', 'requestId', 'secret']);
    const { requestId, secret } = made.body as { requestId: string; secret: string };
    const poll = () => request(server).post('/api/device-approval/requests/status').send({ requestId, secret });
    expect((await poll()).body).toMatchObject({ status: 'pending' });

    const seen = await request(server).post('/api/device-approval/lookup').set('Authorization', login).send({ requestId }).expect(200);
    expect(seen.body).toMatchObject({ device: 'Mac · Hestia App', platform: 'mac' });
    await request(server).post('/api/device-approval/approve').set('Authorization', login).send({ requestId }).expect(200);
    await request(server).post('/api/device-approval/approve').set('Authorization', login).send({ requestId }).expect(409);

    const approved = await poll();
    expect(approved.body).toMatchObject({ status: 'approved' });
    expect((await poll()).body).toEqual({ status: 'done' });
    // The code is an ordinary pairing code: it pairs once, for a login.
    const paired = await request(server).post('/api/auth/pair').send({ code: approved.body.code, device: 'Mac · Hestia App' }).expect(200);
    expect(auth.isValidToken(paired.body.token)).toBe(true);
    const outcome = await request(server).post('/api/device-approval/status').set('Authorization', login).send({ requestId }).expect(200);
    expect(outcome.body).toMatchObject({ status: 'used', device: 'Mac · Hestia App' });
    const revoked = await request(server).post('/api/device-approval/revoke').set('Authorization', login).send({ requestId }).expect(200);
    expect(revoked.body).toEqual({ ok: true, revoked: true });
    expect(auth.isValidToken(paired.body.token)).toBe(false);
  });

  it('the new login remembers which device allowed it, even once that login is gone', async () => {
    await turnOn();
    const { requestId, secret } = (await ask().expect(200)).body as { requestId: string; secret: string };
    // An approver from before names were kept: the name it gives with 允許 stands in.
    await request(server).post('/api/device-approval/approve').set('Authorization', login).send({ requestId, device: 'iPhone · Hestia App' }).expect(200);
    const { code } = (await request(server).post('/api/device-approval/requests/status').send({ requestId, secret })).body as { code: string };
    const paired = await request(server).post('/api/auth/pair').send({ code, device: 'Mac · Hestia App' }).expect(200);
    const list = async () => (await request(server).get('/api/auth/sessions').set('Authorization', `Bearer ${paired.body.token}`).expect(200)).body.sessions
      .find((session: { current: boolean }) => session.current);
    expect(await list()).toMatchObject({ device: 'Mac · Hestia App', grantedBy: { kind: 'approval', device: 'iPhone · Hestia App', signedIn: true } });
    await request(server).post('/api/auth/logout').set('Authorization', login).expect(200);
    expect((await list()).grantedBy).toMatchObject({ device: 'iPhone · Hestia App', signedIn: false });
  });

  it('declining lets nobody in and records nothing', async () => {
    await turnOn();
    const { requestId, secret } = (await ask().expect(200)).body as { requestId: string; secret: string };
    await request(server).post('/api/device-approval/deny').set('Authorization', login).send({ requestId, device: 'iPhone' }).expect(200);
    expect((await request(server).post('/api/device-approval/requests/status').send({ requestId, secret })).body).toEqual({ status: 'denied' });
    const sessions = (await request(server).get('/api/auth/sessions').set('Authorization', login)).body.sessions as unknown[];
    expect(sessions).toHaveLength(1);
  });

  it('a wrong secret reads as expired and counts against the sign-in lockout', async () => {
    await turnOn();
    const { requestId } = (await ask().expect(200)).body as { requestId: string };
    let last: request.Response | null = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      last = await request(server).post('/api/device-approval/requests/status').send({ requestId, secret: `guess-${attempt}` });
      if (last.status === 429) break;
      expect(last.body).toEqual({ status: 'expired' });
    }
    expect(last?.status).toBe(429);
    expect(last?.body.code).toBe('device_approval_busy');
  });

  it('declined: the device hears so', async () => {
    await turnOn();
    const { requestId, secret } = (await ask().expect(200)).body as { requestId: string; secret: string };
    await request(server).post('/api/device-approval/deny').set('Authorization', login).send({ requestId }).expect(200);
    const answer = await request(server).post('/api/device-approval/requests/status').send({ requestId, secret });
    expect(answer.body).toEqual({ status: 'denied' });
  });

  it('turning it off ends what is open; its switch is remote control', async () => {
    await turnOn();
    expect(JSON.parse(await readFile(path.join(stateDir, 'remote-control.json'), 'utf8'))).toEqual({ version: 1, on: true });
    const { requestId } = (await ask().expect(200)).body as { requestId: string };
    await request(server).put('/api/device-approval').set('Authorization', login).send({ enabled: false }).expect(200);
    await request(server).post('/api/device-approval/requests').send({}).expect(401);
    const lookup = await request(server).post('/api/device-approval/lookup').set('Authorization', login).send({ requestId });
    expect(lookup.status).toBe(403);
    expect(lookup.body.code).toBe('device_approval_off');
  });
});

describe('device approval: the signed-in routes', () => {
  it('only a login, never the local tool token, and never a local-only account', async () => {
    await request(server).get('/api/device-approval').expect(401);
    await request(server).get('/api/device-approval').set('x-hestia-token', TOOL_TOKEN).expect(403);
    expect((await request(server).get('/api/device-approval').set('Authorization', login).expect(200)).body).toEqual({ enabled: false });
    const local = `Bearer ${auth.issueSessionToken({ username: 'alice', localOnly: true })}`;
    const answer = await request(server).put('/api/device-approval').set('Authorization', local).send({ enabled: true });
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe('device_approval_local_only');
  });

  it('an unknown request is unknown', async () => {
    await turnOn();
    const answer = await request(server).post('/api/device-approval/lookup').set('Authorization', login).send({ requestId: 'x'.repeat(22) });
    expect(answer.status).toBe(404);
    expect(answer.body.code).toBe('device_approval_unknown');
  });
});
