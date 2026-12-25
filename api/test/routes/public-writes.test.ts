import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../cold-load.js';
import request from 'supertest';

// What answers before a login can't be driven by a web page the person
// happens to open: a page can POST text/plain (or a form) to
// http://127.0.0.1:<port> without the browser asking first, so every
// write in front of the login takes only a JSON body (a page can't send
// one there without CORS, server.ts), refused with 415 before anything is
// counted. And only a well-formed attempt counts as a failed sign-in;
// this computer's own attempts have a bucket of their own and never lock
// out everyone else.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

let stateDir: string;
let createApp: typeof import('../../src/server.js').createApp;
let auth: typeof import('../../src/auth/index.js');
let pairing: typeof import('../../src/auth/pairing.js');

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-public-writes-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  process.env.AUTH_USERNAME = 'alice';
  auth = await import('../../src/auth/index.js');
  pairing = await import('../../src/auth/pairing.js');
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword('correct-horse-battery-staple');
  ({ createApp } = await import('../../src/server.js'));
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  delete process.env.AUTH_USERNAME;
  delete process.env.AUTH_PASSWORD_HASH;
  await rm(stateDir, { recursive: true, force: true });
});

// A public route of a built-in module (device-approval's), standing in.
function openRoute() {
  const router = Router();
  router.post('/requests', (_req, res) => { res.json({ ok: true }); });
  return [{ path: '/device-approval', router }];
}

const REMOTE = { 'X-Forwarded-For': '100.64.0.7' };

describe('a write in front of the login takes only JSON', () => {
  const routes: [string, Record<string, string>][] = [
    ['/api/auth/login', {}],
    ['/api/auth/pair', {}],
    ['/api/auth/pairing-code/status', {}],
    ['/api/identity/proof', {}],
    ['/api/ssh-access/key-check', {}],
    ['/api/device-approval/requests', {}],
    ['/api/push/notices/n1/actions', { 'x-hestia-action-key': 'k'.repeat(43) }],
  ];

  it.each(routes)('%s: text/plain or a form is 415, before anything counts it', async (route, headers) => {
    const app = createApp({ publicRoutes: openRoute() });
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await request(app).post(route).set(headers).set('Content-Type', type).send('{"code":"x"}');
      expect([route, type, res.status, res.body.code]).toEqual([route, type, 415, 'json_required']);
    }
  });

  it('JSON passes on, and a write without a body (signing out) still works', async () => {
    const app = createApp({ publicRoutes: openRoute() });
    expect((await request(app).post('/api/device-approval/requests').set('Content-Type', 'application/json; charset=utf-8').send('{}')).status).toBe(200);
    expect((await request(app).post('/api/auth/logout')).status).toBe(200);
  });

  it('a page sending text/plain to /auth/pair a thousand times locks no one out', async () => {
    const app = createApp();
    for (let i = 0; i < 30; i++) await request(app).post('/api/auth/pair').set(REMOTE).set('Content-Type', 'text/plain').send('{"code":"guess"}');
    const code = pairing.issuePairingCode(undefined, 'remote');
    expect((await request(app).post('/api/auth/pair').set(REMOTE).send({ code })).status).toBe(200);
  });
});

describe('only a well-formed attempt counts', () => {
  it('a body /auth/pair can\'t read is a 400 and no failure', async () => {
    const app = createApp();
    for (let i = 0; i < 30; i++) {
      const res = await request(app).post('/api/auth/pair').set(REMOTE).send({ code: 42 });
      expect(res.status).toBe(400);
    }
    const code = pairing.issuePairingCode(undefined, 'remote');
    expect((await request(app).post('/api/auth/pair').set(REMOTE).send({ code })).status).toBe(200);
  });
});

describe('this computer has a bucket of its own', () => {
  it('its wrong codes never lock out a device on the tailnet', async () => {
    const app = createApp();
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/pair').send({ code: `wrong-${i}` });
    // Locked here, after its own five.
    expect((await request(app).post('/api/auth/pair').send({ code: 'again' })).status).toBe(429);
    // Five more from elsewhere: ten in all, but this computer's aren't in the shared count.
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/pair').set({ 'X-Forwarded-For': `100.64.1.${i}` }).send({ code: `wrong-${i}` });
    const code = pairing.issuePairingCode(undefined, 'remote');
    expect((await request(app).post('/api/auth/pair').set(REMOTE).send({ code })).status).toBe(200);
  });

  it('guesses from everywhere else never lock out this computer', async () => {
    const app = createApp();
    for (let i = 0; i < 12; i++) await request(app).post('/api/auth/pair').set({ 'X-Forwarded-For': `100.64.1.${i}` }).send({ code: `wrong-${i}` });
    expect((await request(app).post('/api/auth/pair').set({ 'X-Forwarded-For': '100.64.2.1' }).send({ code: 'x' })).status).toBe(429);
    const code = pairing.issuePairingCode(undefined, 'remote');
    expect((await request(app).post('/api/auth/pair').send({ code })).status).toBe(200);
  });
});

describe('a message\'s large body is read only once let in', () => {
  it('someone without a login is turned away before 5 MB is parsed', async () => {
    const server = createApp().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const big = JSON.stringify({ text: 'x'.repeat(6 * 1024 * 1024) });
      // Only its first 64 KB sent, the rest held back: an answer then is one
      // that didn't wait for the body. (Sent whole, the server closing the
      // connection under the rest of it raced the answer: supertest's send
      // failed with ECONNRESET whenever the cut came first.)
      const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        let answered = false;
        const req = http.request({
          host: '127.0.0.1', port: (server.address() as AddressInfo).port, method: 'POST', path: '/api/sessions/s1/messages',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(big) },
        }, (res) => {
          answered = true;
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { body += chunk; });
          res.on('end', () => {
            resolve({ status: res.statusCode ?? 0, body });
            req.destroy();
          });
        });
        req.on('error', (error) => { if (!answered) reject(error); });
        req.write(big.slice(0, 64 * 1024));
      });
      // Not 413 (the parser ran first and found it too large): the login check answered.
      expect([answer.status, JSON.parse(answer.body).code]).toEqual([401, 'not_authenticated']);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
