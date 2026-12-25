import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../cold-load.js';
import request from 'supertest';

// The local tool token (the hestia command's) is readable by anything
// running as this user, an agent in a tmux pane included. What it may not
// do is one list (http/toolTokenLimits.ts); each entry is refused to it
// here with 403 login_required, and the same request with a login goes
// through. The one exception it keeps: turning remote control on, which
// the pairing commands need.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

const TOOL = 'tool-token-for-tests';
let stateDir: string;
let createApp: typeof import('../../src/server.js').createApp;
let auth: typeof import('../../src/auth/index.js');
let limits: typeof import('../../src/http/toolTokenLimits.js');

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-tool-limits-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  process.env.AUTH_USERNAME = 'alice';
  auth = await import('../../src/auth/index.js');
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword('correct-horse-battery-staple');
  auth.__setLocalToolTokenForTests(TOOL);
  ({ createApp } = await import('../../src/server.js'));
  limits = await import('../../src/http/toolTokenLimits.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  delete process.env.AUTH_USERNAME;
  delete process.env.AUTH_PASSWORD_HASH;
  await rm(stateDir, { recursive: true, force: true });
});

// Every route on the list answers 200 here when let through: what's
// checked is the guard in front of it, not the route.
function stand(): Router {
  const router = Router();
  router.use((_req, res) => { res.json({ reached: true }); });
  return router;
}

function app() {
  const modules = limits.TOOL_TOKEN_REFUSED.map((rule) => ({
    id: `stand-in-${rule.example.path}`, capabilities: [],
    routes: [{ path: rule.example.path.split('/').slice(0, 2).join('/'), router: stand() }],
  }));
  return createApp({ modules: modules as never });
}

describe('what the local tool token may not do', () => {
  it('lists the actions that change who can reach or run this host', () => {
    const listed = limits.TOOL_TOKEN_REFUSED.map((rule) => `${rule.example.method} ${rule.example.path}`);
    expect(listed).toEqual(expect.arrayContaining([
      'POST /host-install/uninstall',
      'POST /host-install/upgrade',
      'PUT /remote-control',
      'PUT /host-access',
      'PUT /ssh-access/outside',
    ]));
  });

  it.each(['POST /host-install/uninstall', 'POST /host-install/upgrade', 'PUT /ssh-access/outside', 'PUT /host-access'])('%s: refused to the tool token, open to a login', async (line) => {
    const [method, route] = line.split(' ') as ['POST' | 'PUT', string];
    const server = app();
    const call = (headers: Record<string, string>) => request(server)[method.toLowerCase() as 'post' | 'put'](`/api${route}`).set(headers).send({});
    const refused = await call({ 'x-hestia-token': TOOL });
    expect([refused.status, refused.body.code]).toEqual([403, 'login_required']);
    const login = auth.issueSessionToken(undefined, { scope: 'local' });
    expect((await call({ authorization: `Bearer ${login}` })).body).toEqual({ reached: true });
  });

  it('remote control: the tool token may turn it on (the pairing commands), never off', async () => {
    const server = app();
    const put = (on: unknown) => request(server).put('/api/remote-control').set('x-hestia-token', TOOL).send({ on });
    expect((await put(true)).body).toEqual({ reached: true });
    const off = await put(false);
    expect([off.status, off.body.code]).toEqual([403, 'login_required']);
  });

  it('everything else the command does is left alone', async () => {
    const server = app();
    expect((await request(server).get('/api/host-install').set('x-hestia-token', TOOL)).body).toEqual({ reached: true });
    expect((await request(server).get('/api/remote-control').set('x-hestia-token', TOOL)).body).toEqual({ reached: true });
  });
});
