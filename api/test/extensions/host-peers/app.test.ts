import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../../cold-load.js';

// Another host's token (ADR 0064 §12), through
// the real app: it reads this host's status and nothing else, the user's
// own login gives it out and takes it back, and taken back it stops at the
// very next request. A throwaway state folder.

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

const TOOL_TOKEN = 'host-peers-tool-token';
let stateDir: string;
let server: express.Express;
let auth: typeof import('../../../src/auth/index.js');
let login: string;

async function build() {
  const { createApp } = await import('../../../src/server.js');
  const { createHostPeersModule } = await import('../../../src/extensions/host-peers/index.js');
  const { createModuleHost } = await import('../../../src/module-host/ports.js');
  const peers = createHostPeersModule(createModuleHost());
  return createApp({ modules: [peers.module], publicRoutes: peers.publicRoutes });
}

async function give(label = 'pulsar'): Promise<{ id: string; token: string }> {
  const res = await request(server).post('/api/host-peers').set('Authorization', login).send({ label }).expect(201);
  return { id: res.body.peer.id, token: res.body.token };
}

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-host-peers-'));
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

describe('a host peer token reads only the status', () => {
  it('reads the status, named as the peer it was given to', async () => {
    const { id, token } = await give('pulsar');
    const res = await request(server).get('/api/host-peers/status').set('Authorization', `Bearer ${token}`).expect(200);
    expect(res.body).toMatchObject({ v: 1, peer: { id, label: 'pulsar' } });
    expect(typeof res.body.name).toBe('string');
  });

  it('writes nothing: not on its own path, not the tokens, not the rest of the API', async () => {
    const { id, token } = await give();
    const bearer = `Bearer ${token}`;
    const own = await request(server).post('/api/host-peers/status').set('Authorization', bearer).send({});
    expect(own.status).toBe(405);
    expect(own.body.code).toBe('host_peer_read_only');
    // Another token, or taking its own back: only the user's login.
    expect((await request(server).post('/api/host-peers').set('Authorization', bearer).send({ label: 'more' })).status).toBe(401);
    expect((await request(server).delete(`/api/host-peers/${id}`).set('Authorization', bearer)).status).toBe(401);
    // The rest of the API is no login of its own, reads included.
    const writes = await request(server).post('/api/sessions').set('Authorization', bearer).send({ cwd: '/tmp' });
    expect(writes.status).toBe(401);
    expect(writes.body.code).toBe('not_authenticated');
    expect((await request(server).get('/api/sessions').set('Authorization', bearer)).status).toBe(401);
    expect((await request(server).get('/api/host-peers').set('Authorization', bearer)).status).toBe(401);
  });

  it('turns away a request without a token, or with a login instead', async () => {
    const none = await request(server).get('/api/host-peers/status');
    expect(none.status).toBe(401);
    expect(none.body.code).toBe('host_peer_token_invalid');
    expect((await request(server).get('/api/host-peers/status').set('Authorization', login)).status).toBe(401);
    expect((await request(server).get('/api/host-peers/status').set('Authorization', 'Bearer hestia-peer.nope')).status).toBe(401);
  });
});

describe('taking a token back', () => {
  it('stops it at the very next request', async () => {
    const { id, token } = await give();
    const bearer = `Bearer ${token}`;
    await request(server).get('/api/host-peers/status').set('Authorization', bearer).expect(200);
    await request(server).delete(`/api/host-peers/${id}`).set('Authorization', login).expect(204);
    const after = await request(server).get('/api/host-peers/status').set('Authorization', bearer);
    expect(after.status).toBe(401);
    expect(after.body.code).toBe('host_peer_token_invalid');
    // Another peer's token stays good.
    const other = await give('nebula');
    await request(server).get('/api/host-peers/status').set('Authorization', `Bearer ${other.token}`).expect(200);
  });

  it('stays taken back after the backend starts again, and the file keeps no token', async () => {
    const kept = await give('kept');
    const gone = await give('gone');
    await request(server).delete(`/api/host-peers/${gone.id}`).set('Authorization', login).expect(204);
    const file = await readFile(path.join(stateDir, 'host-peers.json'), 'utf8');
    expect(file).not.toContain(kept.token);
    expect(file).not.toContain(kept.token.split('.').pop());
    vi.resetModules();
    auth = await import('../../../src/auth/index.js');
    login = `Bearer ${auth.issueSessionToken({ username: 'alice', localOnly: false })}`;
    server = await build();
    await request(server).get('/api/host-peers/status').set('Authorization', `Bearer ${kept.token}`).expect(200);
    await request(server).get('/api/host-peers/status').set('Authorization', `Bearer ${gone.token}`).expect(401);
    const list = await request(server).get('/api/host-peers').set('Authorization', login).expect(200);
    expect(list.body.peers.map((peer: { label: string }) => peer.label)).toEqual(['kept']);
  });

  it('answers an unknown token id', async () => {
    const res = await request(server).delete('/api/host-peers/nope').set('Authorization', login);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('host_peer_unknown');
  });
});

describe('who gives tokens out', () => {
  it('is only the user\'s own login: not the local tool token, not a local-only account', async () => {
    const tool = await request(server).post('/api/host-peers').set('x-hestia-token', TOOL_TOKEN).send({ label: 'llm' });
    expect(tool.status).toBe(403);
    expect(tool.body.code).toBe('login_required');
    const local = `Bearer ${auth.issueSessionToken({ username: 'bob', localOnly: true })}`;
    const res = await request(server).post('/api/host-peers').set('Authorization', local).send({ label: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('host_peer_local_only');
  });

  it('needs a name for the peer', async () => {
    const res = await request(server).post('/api/host-peers').set('Authorization', login).send({ label: '  ' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });
});
