import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSessionColorsRouter } from '../../../src/extensions/session-colors/router.js';
import { sessionColorsStore } from '../../../src/extensions/session-colors/store.js';
import { sendError } from '../../../src/http/errors.js';

// A colour per session, against a throwaway
// file and a made-up set of sessions.

let root: string;
let file: string;
let sessions: Set<string>;

function app() {
  return express().use(express.json()).use('/session-colors', createSessionColorsRouter({
    store: sessionColorsStore(file),
    sessionExists: async (id) => sessions.has(id),
    http: { sendError },
  }));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hestia-session-colors-'));
  file = path.join(root, 'session-colors.json');
  sessions = new Set(['a', 'b']);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('session colours', () => {
  it('none at first; one set is listed, kept in its own file, and taken off with null', async () => {
    const server = app();
    expect((await request(server).get('/session-colors').expect(200)).body).toEqual({ colors: {} });
    expect((await request(server).put('/session-colors/a').send({ color: 'teal' }).expect(200)).body).toEqual({ sessionId: 'a', color: 'teal' });
    await request(server).put('/session-colors/b').send({ color: 'pink' }).expect(200);
    expect((await request(server).get('/session-colors')).body).toEqual({ colors: { a: 'teal', b: 'pink' } });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, colors: { a: 'teal', b: 'pink' } });
    await request(server).put('/session-colors/a').send({ color: null }).expect(200);
    expect((await request(server).get('/session-colors')).body).toEqual({ colors: { b: 'pink' } });
  });

  it('only the palette\'s colours, never a hex value or anything else', async () => {
    const server = app();
    for (const body of [{ color: '#ff0000' }, { color: 'purple' }, {}, { color: 3 }]) {
      const result = await request(server).put('/session-colors/a').send(body).expect(400);
      expect(result.body.code).toBe('invalid_request');
    }
    expect((await request(server).get('/session-colors')).body).toEqual({ colors: {} });
  });

  it('only for a session there is; a purged one\'s colour goes from the file', async () => {
    const server = app();
    expect((await request(server).put('/session-colors/nope').send({ color: 'red' }).expect(404)).body.code).toBe('not_found');
    await request(server).put('/session-colors/a').send({ color: 'red' }).expect(200);
    sessions.delete('a');
    expect((await request(server).get('/session-colors')).body).toEqual({ colors: {} });
    expect(JSON.parse(await readFile(file, 'utf8')).colors).toEqual({});
  });

  it('keeps a colour a newer build wrote, without offering it to this one\'s app', async () => {
    await writeFile(file, JSON.stringify({ version: 1, colors: { a: 'chartreuse', b: 'blue' } }));
    const server = app();
    expect((await request(server).get('/session-colors')).body).toEqual({ colors: { b: 'blue' } });
    await request(server).put('/session-colors/b').send({ color: 'green' }).expect(200);
    expect(JSON.parse(await readFile(file, 'utf8')).colors).toEqual({ a: 'chartreuse', b: 'green' });
  });

  it('writes one after another: colours set at once are all kept', async () => {
    sessions = new Set(['a', 'b', 'c', 'd']);
    const server = app();
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => request(server).put(`/session-colors/${id}`).send({ color: 'amber' }).expect(200)));
    expect(Object.keys((await request(server).get('/session-colors')).body.colors).sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});
