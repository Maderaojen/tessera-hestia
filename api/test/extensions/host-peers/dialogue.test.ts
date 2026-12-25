import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../../cold-load.js';

// The second layer (docs/specs/host-peers.md 第二層), through the real app
// on both sides: B serves its own archive to a token and nothing outside
// it; A, given B's address and token, copies it into dialogue-peers/<B's
// install id>/ with peer.json v1, and a
// token taken back on B shows on A as the reason the last read failed.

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

type Side = { stateDir: string; app: express.Express; login: string; pullAll(): Promise<void>; installId: string };

const ROW = `${JSON.stringify({ index: 0, user: { text: 'hi', at: '2026-12-01T00:00:00Z' }, assistant: { text: 'hello' } })}\n`;
const dirs: string[] = [];
let listening: Server | null = null;

async function side(prepare?: (stateDir: string) => Promise<void>): Promise<Side> {
  vi.resetModules();
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-host-peers-dialogue-'));
  dirs.push(stateDir);
  process.env.HESTIA_STATE_DIR = stateDir;
  await prepare?.(stateDir);
  const auth = await import('../../../src/auth/index.js');
  const { createApp } = await import('../../../src/server.js');
  const { createHostPeersModule } = await import('../../../src/extensions/host-peers/index.js');
  const { createModuleHost } = await import('../../../src/module-host/ports.js');
  const { stateDirInstallId } = await import('../../../src/identity/index.js');
  const peers = createHostPeersModule(createModuleHost());
  const app = createApp({ modules: [peers.module], publicRoutes: peers.publicRoutes });
  return { stateDir, app, login: `Bearer ${auth.issueSessionToken({ username: 'alice', localOnly: false })}`, pullAll: peers.pullAll, installId: stateDirInstallId() };
}

async function give(b: Side, label = 'quasar'): Promise<{ id: string; token: string }> {
  const res = await request(b.app).post('/api/host-peers').set('Authorization', b.login).send({ label }).expect(201);
  return { id: res.body.peer.id, token: res.body.token };
}

async function archive(stateDir: string): Promise<void> {
  const conversation = path.join(stateDir, 'dialogue', 'pulsar', 'claude', 'hestia-1');
  await mkdir(conversation, { recursive: true });
  await writeFile(path.join(conversation, 'c1.jsonl'), ROW);
  await writeFile(path.join(conversation, 'c1.recap.json'), '{"v":1}');
  await writeFile(path.join(conversation, 'notes.txt'), 'not an archive');
  await writeFile(path.join(stateDir, 'secret.jsonl'), 'outside the archive');
  await symlink(path.join(stateDir, 'secret.jsonl'), path.join(conversation, 'linked.jsonl'));
}

function serve(app: express.Express): Promise<string> {
  return new Promise((resolve) => {
    listening = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(listening!.address() as AddressInfo).port}`));
  });
}

loadTheAppFirst();

beforeEach(() => { dirs.length = 0; });
afterEach(async () => {
  await new Promise<void>((resolve) => (listening ? listening.close(() => resolve()) : resolve()));
  listening = null;
  delete process.env.HESTIA_STATE_DIR;
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('the archive a peer token reads', () => {
  it('lists only the archive\'s own files, with what a copy ties them to', async () => {
    const b = await side(archive);
    const { token } = await give(b);
    const res = await request(b.app).get('/api/host-peers/dialogue/manifest').set('Authorization', `Bearer ${token}`).expect(200);
    expect(res.body).toMatchObject({ v: 1, installId: b.installId, projects: [], folders: {} });
    expect(res.body.files.map((file: { path: string }) => file.path)).toEqual(['pulsar/claude/hestia-1/c1.jsonl', 'pulsar/claude/hestia-1/c1.recap.json']);
    expect(res.body.files[0].size).toBe(Buffer.byteLength(ROW));
  });

  it('gives a listed file and nothing else', async () => {
    const b = await side(archive);
    const bearer = `Bearer ${(await give(b)).token}`;
    const file = await request(b.app).get('/api/host-peers/dialogue/file').query({ path: 'pulsar/claude/hestia-1/c1.jsonl' }).set('Authorization', bearer).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200);
    expect((file.body as Buffer).toString('utf8')).toBe(ROW);
    for (const asked of ['../secret.jsonl', 'pulsar/claude/hestia-1/linked.jsonl', 'pulsar/claude/hestia-1/notes.txt', '/etc/passwd', '../host-peers.json', 'pulsar/../../secret.jsonl']) {
      const res = await request(b.app).get('/api/host-peers/dialogue/file').query({ path: asked }).set('Authorization', bearer);
      expect(res.status, asked).toBe(404);
      expect(res.body.code, asked).toBe('host_peer_file_unknown');
    }
  });

  it('only reads, and only with a token not taken back', async () => {
    const b = await side(archive);
    const { id, token } = await give(b);
    expect((await request(b.app).get('/api/host-peers/dialogue/manifest')).body.code).toBe('host_peer_token_invalid');
    expect((await request(b.app).get('/api/host-peers/dialogue/manifest').set('Authorization', b.login)).status).toBe(401);
    expect((await request(b.app).post('/api/host-peers/dialogue/manifest').set('Authorization', `Bearer ${token}`)).status).toBe(405);
    // The sources are the user's login's, not the token's.
    expect((await request(b.app).get('/api/host-peers/sources').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    await request(b.app).delete(`/api/host-peers/${id}`).set('Authorization', b.login).expect(204);
    expect((await request(b.app).get('/api/host-peers/dialogue/manifest').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });
});

describe('reading another host', () => {
  it('copies its archive under its install id, with peer.json, and keeps the token out of every answer', async () => {
    const b = await side(archive);
    const { token } = await give(b);
    const url = await serve(b.app);
    const a = await side();
    const added = await request(a.app).post('/api/host-peers/sources').set('Authorization', a.login).send({ url, label: 'pulsar', token }).expect(201);
    expect(added.body).toMatchObject({ label: 'pulsar', installId: b.installId, lastPulledAt: null, lastError: null });
    expect(JSON.stringify(added.body)).not.toContain(token);

    await a.pullAll();
    const copy = path.join(a.stateDir, 'dialogue-peers', b.installId);
    expect(await readFile(path.join(copy, 'dialogue', 'pulsar', 'claude', 'hestia-1', 'c1.jsonl'), 'utf8')).toBe(ROW);
    expect(await readFile(path.join(copy, 'dialogue', 'pulsar', 'claude', 'hestia-1', 'c1.recap.json'), 'utf8')).toBe('{"v":1}');
    await expect(stat(path.join(copy, 'dialogue', 'pulsar', 'claude', 'hestia-1', 'linked.jsonl'))).rejects.toThrow();
    const peer = JSON.parse(await readFile(path.join(copy, 'peer.json'), 'utf8'));
    expect(peer).toMatchObject({ v: 1, peer: b.installId, installId: b.installId, label: 'pulsar', projects: [], folders: {} });
    expect(typeof peer.pulledAt).toBe('string');

    const list = await request(a.app).get('/api/host-peers/sources').set('Authorization', a.login).expect(200);
    expect(list.body.sources).toHaveLength(1);
    expect(list.body.sources[0]).toMatchObject({ lastPulledFiles: 2, lastError: null });
    expect(typeof list.body.sources[0].lastPulledAt).toBe('number');
    expect(JSON.stringify(list.body)).not.toContain(token);

    // Nothing changed over there: nothing brought the next time.
    await a.pullAll();
    expect((await request(a.app).get('/api/host-peers/sources').set('Authorization', a.login)).body.sources[0].lastPulledFiles).toBe(0);
  });

  it('records a token taken back over there, and stops when the source is removed here', async () => {
    const b = await side(archive);
    const { id, token } = await give(b);
    const url = await serve(b.app);
    const a = await side();
    const source = (await request(a.app).post('/api/host-peers/sources').set('Authorization', a.login).send({ url, label: 'pulsar', token }).expect(201)).body;
    await request(b.app).delete(`/api/host-peers/${id}`).set('Authorization', b.login).expect(204);
    await a.pullAll();
    const after = (await request(a.app).get('/api/host-peers/sources').set('Authorization', a.login)).body.sources[0];
    expect(after.lastError.code).toBe('host_peer_token_refused');
    await request(a.app).delete(`/api/host-peers/sources/${source.id}`).set('Authorization', a.login).expect(204);
    expect((await request(a.app).get('/api/host-peers/sources').set('Authorization', a.login)).body.sources).toEqual([]);
    expect((await request(a.app).delete(`/api/host-peers/sources/${source.id}`).set('Authorization', a.login)).body.code).toBe('host_peer_source_unknown');
  });

  it('takes over a copy made by hand of the same host instead of copying it again', async () => {
    const b = await side(archive);
    const { token } = await give(b);
    const url = await serve(b.app);
    const served = await stat(path.join(b.stateDir, 'dialogue', 'pulsar', 'claude', 'hestia-1', 'c1.jsonl'));
    const hostName = os.hostname().split('.')[0]!;
    const a = await side(async (stateDir) => {
      // The first step's copy: named after the host, its peer.json without an install id; the same size and time.
      const old = path.join(stateDir, 'dialogue-peers', hostName);
      const file = path.join(old, 'dialogue', 'pulsar', 'claude', 'hestia-1', 'c1.jsonl');
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, ROW.replace('hello', 'HELLO'));
      await utimes(file, served.atime, served.mtime);
      await writeFile(path.join(old, 'peer.json'), JSON.stringify({ v: 1, peer: hostName, projects: [] }));
    });
    await request(a.app).post('/api/host-peers/sources').set('Authorization', a.login).send({ url, label: 'pulsar', token }).expect(201);
    await a.pullAll();
    const copy = path.join(a.stateDir, 'dialogue-peers', b.installId);
    // Kept as it was (not brought again), in the folder now named by the install.
    expect(await readFile(path.join(copy, 'dialogue', 'pulsar', 'claude', 'hestia-1', 'c1.jsonl'), 'utf8')).toContain('HELLO');
    await expect(stat(path.join(a.stateDir, 'dialogue-peers', hostName))).rejects.toThrow();
    expect(JSON.parse(await readFile(path.join(copy, 'peer.json'), 'utf8')).installId).toBe(b.installId);
  });

  it('is refused when the other host can\'t be reached or the token is not one', async () => {
    const a = await side();
    const unreachable = await request(a.app).post('/api/host-peers/sources').set('Authorization', a.login)
      .send({ url: 'http://127.0.0.1:9', label: 'gone', token: 'hestia-peer.abc.def' });
    expect(unreachable.status).toBe(502);
    expect(unreachable.body.code).toBe('host_peer_unreachable');
    const bad = await request(a.app).post('/api/host-peers/sources').set('Authorization', a.login).send({ url: 'http://example.com', label: 'x', token: 'nope' });
    expect(bad.status).toBe(400);
    const tool = await request(a.app).get('/api/host-peers/sources').set('x-hestia-token', 'whatever');
    expect([401, 403]).toContain(tool.status);
  });
});
