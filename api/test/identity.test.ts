import { createHash, createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from './cold-load.js';
import request from 'supertest';
import { identityProofInput, loginPublicIdInput } from '../src/contract/identity.js';

// Which install a backend is (docs/plans/host-routes.md stage 1): an id
// kept in its state folder, and a proof that it holds a device's login
// without the device sending its token.

vi.mock('../src/multiplexer/index.js', () => ({
  multiplexerMeta: () => ({ id: 'tmux', capabilities: ['external_sessions', 'shell_context'] }),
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

let stateDir: string;
let createApp: typeof import('../src/server.js').createApp;
let auth: typeof import('../src/auth/index.js');
let identity: typeof import('../src/identity/index.js');

loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-identity-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  auth = await import('../src/auth/index.js');
  ({ createApp } = await import('../src/server.js'));
  identity = await import('../src/identity/index.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const publicId = (token: string) => createHash('sha256').update(loginPublicIdInput(digest(token))).digest('hex');
const expectedMac = (token: string, nonce: string) => createHmac('sha256', digest(token)).update(identityProofInput(nonce)).digest('base64url');
const NONCE = 'n0nce-0123456789abcdef';

describe('install id', () => {
  it('is made once and kept in the state folder; another folder (another install) has another', async () => {
    const first = identity.loadInstallId(stateDir);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(identity.loadInstallId(stateDir)).toBe(first);
    expect((await readFile(path.join(stateDir, identity.INSTALL_ID_FILE), 'utf8')).trim()).toBe(first);
    const other = await mkdtemp(path.join(os.tmpdir(), 'hestia-identity-other-'));
    try {
      expect(identity.loadInstallId(other)).not.toBe(first);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it('a saved id it cannot read is not replaced: the same machine keeps being the same install', async () => {
    const file = path.join(stateDir, identity.INSTALL_ID_FILE);
    await mkdir(file); // reading it fails, as an unreadable file's would (EISDIR, not ENOENT)
    expect(() => identity.loadInstallId(stateDir)).toThrow();
    expect((await stat(file)).isDirectory()).toBe(true);
  });

  it('is in GET /meta with its capability', async () => {
    const res = await request(createApp({ installId: () => 'install-a' })).get('/api/meta').set('Authorization', `Bearer ${auth.issueSessionToken()}`);
    expect(res.body.identity).toEqual({ installId: 'install-a' });
    expect(res.body.capabilities).toContain('install_identity');
  });
});

describe('POST /api/identity/proof', () => {
  it('proves a login it holds, without a login and without the token', async () => {
    const token = auth.issueSessionToken();
    const res = await request(createApp({ installId: () => 'install-a' })).post('/api/identity/proof').send({ session: publicId(token), nonce: NONCE });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ v: 1, installId: 'install-a', mac: expectedMac(token, NONCE) });
  });

  it('a login it does not hold gets an answer of the same shape that matches nothing', async () => {
    const res = await request(createApp({ installId: () => 'install-a' })).post('/api/identity/proof').send({ session: publicId('not-a-token'), nonce: NONCE });
    expect(res.status).toBe(200);
    expect(res.body.mac).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.mac).not.toBe(expectedMac('not-a-token', NONCE));
  });

  it('a revoked login is not proven', async () => {
    const token = auth.issueSessionToken();
    auth.revokeToken(token);
    const res = await request(createApp()).post('/api/identity/proof').send({ session: publicId(token), nonce: NONCE });
    expect(res.body.mac).not.toBe(expectedMac(token, NONCE));
  });

  it('refuses a malformed request', async () => {
    const app = createApp();
    expect((await request(app).post('/api/identity/proof').send({ session: 'x', nonce: NONCE })).status).toBe(400);
    expect((await request(app).post('/api/identity/proof').send({ session: publicId('t'), nonce: 'short' })).body.code).toBe('invalid_request');
  });

  it('answers each source at most PROOFS_PER_MINUTE times a minute', async () => {
    const app = createApp({ installId: () => 'install-a' });
    const body = { session: publicId('t'), nonce: NONCE };
    for (let i = 0; i < identity.PROOFS_PER_MINUTE; i++) expect((await request(app).post('/api/identity/proof').send(body)).status).toBe(200);
    const limited = await request(app).post('/api/identity/proof').send(body);
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('rate_limited');
  });
});
