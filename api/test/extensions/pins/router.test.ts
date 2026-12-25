import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PINS_MAX } from '../../../src/contract/pins.js';
import { createPinsRouter } from '../../../src/extensions/pins/router.js';
import { createPins, type PinsService } from '../../../src/extensions/pins/service.js';
import { pinsStore } from '../../../src/extensions/pins/store.js';
import { sendError } from '../../../src/http/errors.js';

// What is pinned on a host (ADR 0128, contract/pins.ts), against a
// throwaway file and a made-up set of sessions.

let root: string;
let file: string;
let sessions: Set<string>;
let pins: PinsService;

function app() {
  pins = createPins({ store: pinsStore(file), sessionExists: async (id) => sessions.has(id) });
  return express().use(express.json()).use('/pins', createPinsRouter({ pins, http: { sendError } }));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hestia-pins-'));
  file = path.join(root, 'pins.json');
  sessions = new Set(['a', 'b', 'c']);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const saved = async () => JSON.parse(await readFile(file, 'utf8'));

describe('pins on the host', () => {
  it('none at first; sessions and files pinned in order, kept in their own file', async () => {
    const server = app();
    expect((await request(server).get('/pins').expect(200)).body).toEqual({ sessions: [], files: [] });
    await request(server).post('/pins/sessions').send({ pin: 'b' }).expect(200);
    await request(server).post('/pins/sessions').send({ pin: 'a' }).expect(200);
    await request(server).post('/pins/files').send({ pin: { project: 'app', path: 'docs/TODO.md' } }).expect(200);
    const last = await request(server).post('/pins/files').send({ pin: { project: null, path: '/Users/me/notes.md' } }).expect(200);
    const expected = { sessions: ['b', 'a'], files: [{ project: 'app', path: 'docs/TODO.md' }, { project: null, path: '/Users/me/notes.md' }] };
    expect(last.body).toEqual(expected);
    expect((await request(server).get('/pins')).body).toEqual(expected);
    expect(await saved()).toEqual({ version: 1, ...expected });
  });

  it('pinned again is not doubled; `before` puts it before that pin', async () => {
    const server = app();
    for (const id of ['a', 'b']) await request(server).post('/pins/sessions').send({ pin: id }).expect(200);
    await request(server).post('/pins/sessions').send({ pin: 'a' }).expect(200);
    expect((await request(server).get('/pins')).body.sessions).toEqual(['b', 'a']);
    expect((await request(server).post('/pins/sessions').send({ pin: 'c', before: 'b' }).expect(200)).body.sessions).toEqual(['c', 'b', 'a']);
    expect((await request(server).post('/pins/sessions').send({ pin: 'a', before: 'c' }).expect(200)).body.sessions).toEqual(['a', 'c', 'b']);
  });

  it('unpins one, the rest keep their order; unpinning what isn\'t pinned is no error', async () => {
    const server = app();
    for (const id of ['a', 'b', 'c']) await request(server).post('/pins/sessions').send({ pin: id }).expect(200);
    await request(server).post('/pins/files').send({ pin: { project: 'app', path: 'a.md' } }).expect(200);
    await request(server).post('/pins/files').send({ pin: { project: null, path: '/x/b.md' } }).expect(200);
    expect((await request(server).delete('/pins/sessions/b').expect(200)).body.sessions).toEqual(['a', 'c']);
    expect((await request(server).delete('/pins/sessions/zzz').expect(200)).body.sessions).toEqual(['a', 'c']);
    expect((await request(server).delete('/pins/files').query({ project: 'app', path: 'a.md' }).expect(200)).body.files).toEqual([{ project: null, path: '/x/b.md' }]);
    expect((await request(server).delete('/pins/files').query({ path: '/x/b.md' }).expect(200)).body.files).toEqual([]);
  });

  it('two devices pinning at once both land', async () => {
    sessions = new Set(['a', 'b', 'c', 'd', 'e', 'f']);
    const server = app();
    await Promise.all([
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => request(server).post('/pins/sessions').send({ pin: id }).expect(200)),
      ...['x.md', 'y.md', 'z.md'].map((name) => request(server).post('/pins/files').send({ pin: { project: 'app', path: name } }).expect(200)),
    ]);
    const body = (await request(server).get('/pins')).body;
    expect([...body.sessions].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(body.files.map((pin: { path: string }) => pin.path).sort()).toEqual(['x.md', 'y.md', 'z.md']);
  });

  it('a session must be on the host; a pin outlives the trash, not the purge', async () => {
    const server = app();
    expect((await request(server).post('/pins/sessions').send({ pin: 'nope' }).expect(404)).body.code).toBe('not_found');
    await request(server).post('/pins/sessions').send({ pin: 'a' }).expect(200);
    await request(server).post('/pins/sessions').send({ pin: 'b' }).expect(200);
    // In the trash the session still has its record: still pinned.
    expect((await request(server).get('/pins')).body.sessions).toEqual(['a', 'b']);
    sessions.delete('a');
    expect((await request(server).get('/pins')).body.sessions).toEqual(['b']);
    expect((await saved()).sessions).toEqual(['b']);
  });

  it('refuses what isn\'t a pin', async () => {
    const server = app();
    for (const [kind, pin] of [
      ['sessions', ''], ['sessions', 3], ['sessions', 'a/b'],
      ['files', { project: null, path: 'relative.md' }], ['files', { project: 'app', path: '/abs.md' }],
      ['files', { project: 'app', path: '../out.md' }], ['files', 'a.md'],
    ] as const) {
      expect((await request(server).post(`/pins/${kind}`).send({ pin }).expect(400)).body.code).toBe('invalid_request');
    }
    expect((await request(server).post('/pins/folders').send({ pin: '/x' }).expect(404)).body.code).toBe('not_found');
    expect((await request(server).get('/pins')).body).toEqual({ sessions: [], files: [] });
  });

  it('at most PINS_MAX of a kind', async () => {
    await writeFile(file, JSON.stringify({ version: 1, sessions: [], files: Array.from({ length: PINS_MAX }, (_, i) => ({ project: 'app', path: `f${i}.md` })) }));
    const server = app();
    const refused = await request(server).post('/pins/files').send({ pin: { project: 'app', path: 'one-more.md' } }).expect(409);
    expect(refused.body).toMatchObject({ code: 'pins_full', params: { limit: String(PINS_MAX) } });
    // One already pinned can still be moved.
    await request(server).post('/pins/files').send({ pin: { project: 'app', path: 'f5.md' } }).expect(200);
  });

  it('a folder moved takes the pinned files in no project along, once each', async () => {
    const server = app();
    for (const pin of [{ project: null, path: '/old/a.md' }, { project: 'app', path: 'old/b.md' }, { project: null, path: '/new/a.md' }, { project: null, path: '/else/c.md' }]) {
      await request(server).post('/pins/files').send({ pin }).expect(200);
    }
    const map = (p: string) => (p === '/old' || p.startsWith('/old/') ? `/new${p.slice('/old'.length)}` : null);
    expect(await pins.relocate(map, false)).toBe(1);
    expect((await saved()).files).toHaveLength(4);
    expect(await pins.relocate(map, true)).toBe(1);
    expect((await request(server).get('/pins')).body.files).toEqual([
      { project: null, path: '/new/a.md' }, { project: 'app', path: 'old/b.md' }, { project: null, path: '/else/c.md' },
    ]);
  });
});
