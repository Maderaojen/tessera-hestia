import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../../cold-load.js';

// What a module shares (docs/specs/host-peers.md §5b), through the real app:
// only a token given for it reads it, only by GET, and a token without the
// scope — every one from before — is told so, never what is there.

let stateDir: string;
let app: express.Express;
let login: string;
let offer: (id: string, answer: (what: string, query: Readonly<Record<string, string>>) => Promise<unknown>) => () => void;

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-host-peers-shares-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  const auth = await import('../../../src/auth/index.js');
  const { createApp } = await import('../../../src/server.js');
  const { createHostPeersModule } = await import('../../../src/extensions/host-peers/index.js');
  const { createModuleHost } = await import('../../../src/module-host/ports.js');
  const host = createModuleHost();
  const peers = createHostPeersModule(host);
  app = createApp({ modules: [peers.module], publicRoutes: peers.publicRoutes });
  login = `Bearer ${auth.issueSessionToken({ username: 'alice', localOnly: false })}`;
  offer = (id, answer) => host.peers!.offer({ id, answer });
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const give = (body: object) => request(app).post('/api/host-peers').set('Authorization', login).send(body);
const read = (token: string, route: string) => request(app).get(`/api/host-peers/share/${route}`).set('Authorization', `Bearer ${token}`);

describe('a module\'s share', () => {
  it('is read with a token given for it, its query passed on', async () => {
    offer('letters', async (what, query) => (what === 'list' ? { asked: query } : null));
    const given = await give({ label: 'nova', scopes: ['letters'] }).expect(201);
    expect(given.body.peer.scopes).toEqual(['letters']);
    expect((await read(given.body.token, 'letters/list?a=1&b=2&b=3')).body).toEqual({ asked: { a: '1' } });
    expect((await read(given.body.token, 'letters/other')).body.code).toBe('host_peer_share_unknown');
    expect((await read(given.body.token, 'numbers/list')).body.code).toBe('host_peer_scope_missing');
    await request(app).post('/api/host-peers/share/letters/list').set('Authorization', `Bearer ${given.body.token}`).expect(405);
  });

  it('is not read with a token without the scope, nor with the user\'s login', async () => {
    offer('letters', async () => ({ secret: true }));
    const { token } = (await give({ label: 'nova' }).expect(201)).body;
    const refused = await read(token, 'letters/list');
    expect([refused.status, refused.body.code]).toEqual([403, 'host_peer_scope_missing']);
    // It says the same of a share that isn't there.
    expect((await read(token, 'nothing/list')).body.code).toBe('host_peer_scope_missing');
    await request(app).get('/api/host-peers/share/letters/list').set('Authorization', login).expect(401);
  });

  it('a scope is given only for what this host shares; the share gone, its tokens read nothing', async () => {
    expect((await give({ label: 'nova', scopes: ['letters'] })).body.code).toBe('host_peer_share_unknown');
    await give({ label: 'nova', scopes: ['../x'] }).expect(400);
    const stop = offer('letters', async () => ({}));
    const { token } = (await give({ label: 'nova', scopes: ['letters'] }).expect(201)).body;
    stop();
    expect((await read(token, 'letters/list')).status).toBe(404);
  });
});
