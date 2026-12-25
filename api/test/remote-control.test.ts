import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from './cold-load.js';
import { parseServeStatus } from '../src/host-platform/tailscale.js';

// 遠端控制 (docs/plans/connect-tightening.md 第 2 階段): which way a request
// came, the setting and its file, the one-time migration for hosts already
// in use (every combination of what they had), the gate — every way ×
// every login scope, an SSH forward's remote login included, /auth/status
// too, streams ended when it is turned off — the page's GET/PUT, the
// pairing code's scope, the older apps' /api/host-access, `hestia
// connect`'s question, 能從哪裡連, the notice when a paired device adds
// another, and the installer's helper. On real servers on free ports, each
// with its own state folder.

vi.mock('../src/tmux.js', () => ({
  newSession: vi.fn(async () => {}),
  killSession: vi.fn(async () => {}),
  listManagedSessionNames: vi.fn(async () => [] as string[]),
  capturePane: vi.fn(async () => ''),
  getPaneSize: vi.fn(async () => null),
  sendText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  sendCommandLine: vi.fn(async () => {}),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/tailscale/1.104.1');
// quasar's serve (Tailscale 1.104.1, names scrubbed): 8443 → the dev backend's 4792, 10000 → the production one's 4791.
const quasarServe = parseServeStatus(JSON.parse(readFileSync(path.join(fixtures, 'serve-status.json'), 'utf8')));
const PASSWORD = 'correct-horse-battery-staple';
const loopback = (headers: Record<string, string> = {}) => ({ socket: { remoteAddress: '127.0.0.1' }, headers });

type Rc = typeof import('../src/remote-control/index.js');
type Auth = typeof import('../src/auth/index.js');
type SshForward = typeof import('../src/ssh-forward/listener.js');

let stateDir: string;
let file: string;
let servers: http.Server[] = [];
let rc: Rc;
let auth: Auth;
let mediaTokens: typeof import('../src/auth/mediaTokens.js');
let lockout: typeof import('../src/auth/lockout.js');
let pairing: typeof import('../src/auth/pairing.js');
let sshForward: SshForward;

loadTheAppFirst();

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-remote-control-'));
  file = path.join(stateDir, 'remote-control.json');
  vi.resetModules();
  process.env.HESTIA_STATE_DIR = stateDir;
  process.env.AUTH_USERNAME = 'alice';
  auth = await import('../src/auth/index.js');
  mediaTokens = await import('../src/auth/mediaTokens.js');
  lockout = await import('../src/auth/lockout.js');
  pairing = await import('../src/auth/pairing.js');
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword(PASSWORD);
  rc = await import('../src/remote-control/index.js');
  sshForward = await import('../src/ssh-forward/listener.js');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })));
  servers = [];
  vi.restoreAllMocks();
  await auth.__sessionTokensWrittenForTests();
  delete process.env.HESTIA_STATE_DIR;
  delete process.env.AUTH_USERNAME;
  delete process.env.AUTH_PASSWORD_HASH;
  await rm(stateDir, { recursive: true, force: true });
});

const NOTHING_BEFORE = { tailnet: false, joining: false, unscopedLogins: 0 };
const open = (earlier = NOTHING_BEFORE) => rc.openRemoteControlStore({ file, earlier: async () => earlier, log: () => {}, warn: () => {} });

/** `app` on a free port; `ssh`: as the SSH listener main.ts opens beside the API's port (ssh-forward/listener.ts). */
async function listen(app: http.RequestListener, options: { ssh?: boolean } = {}): Promise<string> {
  const server = await new Promise<http.Server>((resolve) => {
    const made = http.createServer(app);
    if (options.ssh) sshForward.markSshForwardServer(made);
    const listening = made.listen(0, '127.0.0.1', () => resolve(listening));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

type Reply = { status: number; body: string };
/** A request as it arrives: from this computer (or an SSH forward, which looks the same), or relayed by tailscale serve. */
function send(origin: string, route: string, options: { via?: 'here' | 'tailnet' | 'other'; method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
  const { port } = new URL(origin);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const via = options.via ?? 'here';
  const relay = via === 'tailnet'
    ? { Host: 'box.tail1.ts.net', 'X-Forwarded-For': '100.64.0.7' }
    : via === 'other' ? { Host: 'box.example.com', 'X-Forwarded-For': '203.0.113.9' } : { Host: `127.0.0.1:${port}` };
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: route, method: options.method ?? 'GET',
      headers: { ...relay, ...(payload ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const code = (reply: Reply) => (JSON.parse(reply.body) as { code?: string }).code;

const NO_WAYS = {
  port: 4792, tailscaleStatus: async () => null, tailscaleServe: async () => null, sshPort: async () => 22,
  banner: async () => ({ kind: 'refused' as const }), remoteLoginSetting: true, outsideAddress: async () => null,
};

/** The app as main.ts makes it, with remote control `on`: `origin` is the API's port, `ssh` the SSH listener's. */
async function start(on: boolean) {
  await writeFile(file, JSON.stringify({ version: 1, on }));
  const { createApp } = await import('../src/server.js');
  const store = await open();
  const app = createApp({ installId: () => 'install-1', remoteControl: { store, ways: NO_WAYS } });
  return { store, origin: await listen(app), ssh: await listen(app, { ssh: true }) };
}

describe('which way a request came in', () => {
  it('this computer: direct loopback without forwarding headers', () => {
    expect(rc.reachedBy(loopback())).toBe('thisComputer');
    expect(rc.reachedBy({ socket: { remoteAddress: '::1' }, headers: {} })).toBe('thisComputer');
  });

  it('the tailnet: the address tailscale serve wrote last is a tailnet one', () => {
    expect(rc.reachedBy(loopback({ 'x-forwarded-for': '100.64.0.7' }))).toBe('tailnet');
    expect(rc.reachedBy(loopback({ 'x-forwarded-for': 'fd7a:115c:a1e0::1234' }))).toBe('tailnet');
    expect(rc.reachedBy(loopback({ 'x-forwarded-for': '203.0.113.9, 100.64.0.7' }))).toBe('tailnet');
    expect(rc.reachedBy(loopback({ 'x-forwarded-for': '100.64.0.7, 203.0.113.9' }))).toBe('other');
  });

  it('any other relay is neither, and Tailscale’s address ranges only count', () => {
    expect(rc.reachedBy(loopback({ host: 'box.tail1.ts.net', 'x-forwarded-for': '203.0.113.9' }))).toBe('other');
    expect(rc.reachedBy(loopback({ 'cf-connecting-ip': '100.64.0.7' }))).toBe('other');
    expect(rc.reachedBy({ socket: { remoteAddress: '100.64.0.7' }, headers: {} })).toBe('other');
    expect(rc.isTailnetAddress('100.64.0.0')).toBe(true);
    expect(rc.isTailnetAddress('100.128.0.1')).toBe(false);
    expect(rc.isTailnetAddress('box.tail1.ts.net')).toBe(false);
  });

  // Funnel marks what it relays from the public internet; its last hop may
  // still read as a tailnet address (a Funnel ingress node's), so the mark
  // alone decides.
  it('the SSH listener: ssh, whatever the request carries', async () => {
    const express = (await import('express')).default;
    const app = express();
    app.get('/way', (req, res) => { res.json(rc.reachedBy(req)); });
    const ssh = await listen(app, { ssh: true });
    const here = await listen(app);
    expect(JSON.parse((await send(ssh, '/way')).body)).toBe('ssh');
    expect(JSON.parse((await send(ssh, '/way', { headers: { 'X-Forwarded-For': '100.64.0.7' } })).body)).toBe('ssh');
    expect(JSON.parse((await send(here, '/way')).body)).toBe('thisComputer');
  });

  it('anything Funnel relayed is other, whatever its address says', () => {
    expect(rc.reachedBy(loopback({ 'tailscale-funnel-request': '?1', 'x-forwarded-for': '100.64.0.7' }))).toBe('other');
    expect(rc.reachedBy(loopback({ 'tailscale-funnel-request': '', 'x-forwarded-for': 'fd7a:115c:a1e0::1234' }))).toBe('other');
    expect(rc.reachedBy(loopback({ 'tailscale-funnel-request': '?1' }))).toBe('other');
  });
});

describe('remote-control.json', () => {
  it('a change is written whole, for this user only, and kept', async () => {
    const store = await open();
    expect(await store.update({ on: true })).toEqual({ on: true });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, on: true });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await open()).current()).toEqual({ on: true });
  });

  it('a file that isn’t a setting is read as off', async () => {
    await writeFile(file, '{"version":1,"on":"yes"}');
    expect((await open({ ...NOTHING_BEFORE, tailnet: true })).current()).toEqual({ on: false });
  });

  it('a change someone else wrote (the installer’s yes) is read on the next look, two seconds apart at most', async () => {
    await writeFile(file, JSON.stringify({ version: 1, on: false }));
    let clock = 0;
    const store = await rc.openRemoteControlStore({ file, earlier: async () => NOTHING_BEFORE, now: () => clock });
    await writeFile(file, JSON.stringify({ version: 1, on: true }, null, 2));
    await store.refresh();
    expect(store.current().on).toBe(false);
    clock = 2_500;
    await store.refresh();
    expect(store.current().on).toBe(true);
  });
});

describe('the migration (written once, the old files kept)', () => {
  async function migrate(files: Record<string, unknown>, unscopedLogins = 0): Promise<boolean> {
    for (const [name, value] of Object.entries(files)) await writeFile(path.join(stateDir, name), typeof value === 'string' ? value : JSON.stringify(value));
    const store = await rc.openRemoteControlStore({ file, earlier: () => rc.readEarlierSetting(stateDir, unscopedLogins), log: () => {} });
    return store.current().on;
  }

  const CASES: Array<[string, Record<string, unknown>, number, boolean]> = [
    ['a new install: nothing before', {}, 0, false],
    ['the tailnet was let in (host-access.json)', { 'host-access.json': { version: 1, localNetwork: false, tailnet: true } }, 0, true],
    ['the tailnet was off and nobody signed in', { 'host-access.json': { version: 1, localNetwork: false, tailnet: false } }, 0, false],
    ['讓新裝置登入 was on (device-joining.json)', { 'device-joining.json': { enabled: true } }, 0, true],
    ['讓新裝置登入 off, an older switch on beside it: device-joining.json wins', { 'device-joining.json': { enabled: false }, 'device-invite.json': { enabled: true } }, 0, false],
    ['before device-joining.json: any of the three older switches on', { 'device-approval.json': { enabled: true } }, 0, true],
    ['a broken old file counts as off', { 'host-access.json': '{', 'connect-push.json': 'nope' }, 0, false],
    ['logins from before scopes: someone uses it', { 'host-access.json': { version: 1, localNetwork: false, tailnet: false } }, 2, true],
    ['everything at once', { 'host-access.json': { version: 1, localNetwork: false, tailnet: true }, 'device-joining.json': { enabled: true } }, 1, true],
  ];
  for (const [name, files, logins, on] of CASES) {
    it(`${name}: ${on ? 'on' : 'off'}`, async () => {
      expect(await migrate(files, logins)).toBe(on);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, on });
      for (const [each, value] of Object.entries(files)) {
        expect(await readFile(path.join(stateDir, each), 'utf8')).toBe(typeof value === 'string' ? value : JSON.stringify(value));
      }
    });
  }

  it('once written, never again: the old files changing later change nothing', async () => {
    expect(await migrate({})).toBe(false);
    await writeFile(path.join(stateDir, 'host-access.json'), JSON.stringify({ version: 1, localNetwork: false, tailnet: true }));
    const earlier = vi.fn(async () => ({ tailnet: true, joining: true, unscopedLogins: 3 }));
    const store = await rc.openRemoteControlStore({ file, earlier });
    expect(store.current().on).toBe(false);
    expect(earlier).not.toHaveBeenCalled();
  });

  it('a login saved before scopes is counted, read as remote, and written back with its scope; a local-only account’s isn’t counted', async () => {
    process.env.AUTH_LOCAL_USERS = `bot=${auth.hashPassword('x')}`;
    const tokens = path.join(stateDir, 'session-tokens.json');
    const fingerprint = (hash: string) => createHash('sha256').update(`hestia-session:${hash}`).digest('hex');
    const now = Date.now();
    const old = (username: string, localOnly: boolean, hash: string, n: number) => ({ digest: n.toString(16).padStart(64, '0'), username, localOnly, passwordFingerprint: fingerprint(hash), createdAt: now, lastUsedAt: now, device: `d${n}` });
    await writeFile(tokens, JSON.stringify({ version: 1, tokens: [
      old('alice', false, process.env.AUTH_PASSWORD_HASH!, 1),
      old('bot', true, process.env.AUTH_LOCAL_USERS.split('=')[1]!, 2),
    ] }));
    await auth.loadSessionTokens(tokens);
    expect(auth.unscopedLoginCount()).toBe(1);
    expect(auth.listPairedDevices(null).map((each) => each.device)).toEqual(['d1']);
    auth.issueSessionToken();
    await auth.__sessionTokensWrittenForTests();
    const saved = JSON.parse(await readFile(tokens, 'utf8')) as { tokens: { device?: string; scope?: string }[] };
    expect(saved.tokens.find((each) => each.device === 'd1')?.scope).toBe('remote');
    expect(saved.tokens.find((each) => each.device === 'd2')?.scope).toBe('local');
    delete process.env.AUTH_LOCAL_USERS;
  });
});

describe('the gate: way × login scope', () => {
  it('on: this computer, the tailnet, a remote and a local login all get in; another relay never', async () => {
    const { origin } = await start(true);
    const remote = auth.issueSessionToken(undefined, { scope: 'remote' });
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    for (const via of ['here', 'tailnet'] as const) {
      for (const token of [remote, local]) expect((await send(origin, '/api/auth/status', { via, headers: bearer(token) })).status).toBe(200);
      expect((await send(origin, '/api/health', { via })).status).toBe(200);
    }
    const other = await send(origin, '/api/health', { via: 'other' });
    expect(other.status).toBe(403);
    expect(code(other)).toBe('host_access_denied');
  });

  it('off: the tailnet is turned away, /auth/status and /health too, whatever login it carries', async () => {
    const { origin } = await start(false);
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    for (const route of ['/api/health', '/api/auth/status']) {
      const reply = await send(origin, route, { via: 'tailnet', headers: bearer(local) });
      expect(reply.status).toBe(403);
      expect(code(reply)).toBe('remote_control_off');
    }
  });

  it('off: a remote login over an SSH forward (looks like this computer) is turned away, /auth/status too', async () => {
    const { origin } = await start(false);
    const remote = auth.issueSessionToken(undefined, { scope: 'remote' });
    for (const route of ['/api/auth/status', '/api/meta', '/api/remote-control']) {
      const reply = await send(origin, route, { headers: bearer(remote) });
      expect(reply.status).toBe(403);
      expect(code(reply)).toBe('remote_control_off');
    }
  });

  it('the SSH listener: off, turned away whatever login it carries, /health and /auth/status too; on, in like the tailnet', async () => {
    const off = await start(false);
    const remote = auth.issueSessionToken(undefined, { scope: 'remote' });
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    for (const headers of [bearer(remote), bearer(local), {}]) {
      for (const route of ['/api/health', '/api/auth/status', '/api/meta']) {
        const reply = await send(off.ssh, route, { headers });
        expect(reply.status).toBe(403);
        expect(code(reply)).toBe('remote_control_off');
      }
    }
    // The same request on the API's own port is this computer's.
    expect((await send(off.origin, '/api/auth/status', { headers: bearer(local) })).status).toBe(200);
    await off.store.update({ on: true });
    for (const token of [remote, local]) expect((await send(off.ssh, '/api/auth/status', { headers: bearer(token) })).status).toBe(200);
    expect((await send(off.ssh, '/api/health')).status).toBe(200);
  });

  it('the SSH listener is never this computer: no local-only account, no hestia command token, its own lockout', async () => {
    process.env.AUTH_LOCAL_USERS = `bot=${auth.hashPassword(PASSWORD)}`;
    const { ssh, origin } = await start(true);
    const asBot = { method: 'POST', body: { username: 'bot', password: PASSWORD } };
    expect((await send(origin, '/api/auth/login', asBot)).status).toBe(200);
    expect((await send(ssh, '/api/auth/login', asBot)).status).toBe(401);
    auth.__setLocalToolTokenForTests('tool-token');
    const tool = { 'X-Hestia-Token': 'tool-token' };
    expect((await send(origin, '/api/remote-control', { headers: tool })).status).toBe(200);
    expect((await send(ssh, '/api/remote-control', { headers: tool })).status).toBe(401);
    const express = (await import('express')).default;
    const app = express();
    app.get('/source', (req, res) => { res.json({ source: auth.loginSource(req), local: auth.isLocalRequest(req) }); });
    const viaSsh = JSON.parse((await send(await listen(app, { ssh: true }), '/source')).body) as { source: string; local: boolean };
    expect(viaSsh.local).toBe(false);
    expect(viaSsh.source).not.toBe(lockout.LOCAL_LOGIN_SOURCE);
    delete process.env.AUTH_LOCAL_USERS;
  });

  it('off: this computer’s own logins, the hestia command and no login at all get in', async () => {
    const { origin } = await start(false);
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    expect(JSON.parse((await send(origin, '/api/auth/status', { headers: bearer(local) })).body)).toMatchObject({ authenticated: true, scope: 'local' });
    auth.__setLocalToolTokenForTests('tool-token');
    expect((await send(origin, '/api/remote-control', { headers: { 'X-Hestia-Token': 'tool-token' } })).status).toBe(200);
    expect(JSON.parse((await send(origin, '/api/auth/status')).body)).toEqual({ authenticated: false });
    expect((await send(origin, '/api/health')).status).toBe(200);
  });

  it('a stream ticket and an image token carry their login’s scope', async () => {
    const { origin } = await start(false);
    const remote = auth.issueSessionToken(undefined, { scope: 'remote' });
    await rc.sharedRemoteControl();
    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: bearer(remote) };
    const ticket = auth.issueStreamTicket(req)!;
    const media = mediaTokens.issueMediaToken(remote, { username: 'alice', localOnly: false });
    expect(auth.requestScope({ ...loopback(), query: { ticket } })).toBe('remote');
    expect(auth.requestScope({ ...loopback(), query: { media } })).toBe('remote');
    const streamed = await send(origin, `/api/sessions/events?ticket=${ticket}`);
    expect(streamed.status).toBe(403);
    expect(code(streamed)).toBe('remote_control_off');
  });

  it('turning it off ends what a remote device has open — over the tailnet or an SSH forward — not what this computer has', async () => {
    const store = await open();
    await store.update({ on: true });
    const express = (await import('express')).default;
    const app = express();
    app.use(rc.remoteControlGate(store, () => {}));
    // The streams as the server holds them, in the order they open.
    const streams: http.ServerResponse[] = [];
    app.get('/stream', (_req, res) => { streams.push(res); res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': open\n\n'); });
    const origin = await listen(app);
    const { port } = new URL(origin);
    const remote = auth.issueSessionToken(undefined, { scope: 'remote' });
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    const opened = (headers: Record<string, string>) => new Promise<http.IncomingMessage>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/stream', headers }, resolve).on('error', reject);
    });
    const ended = (res: http.IncomingMessage) => new Promise<void>((resolve) => {
      res.on('data', () => {});
      res.on('close', resolve);
      res.on('error', () => resolve());
    });
    const hears = (res: http.IncomingMessage, text: string) => new Promise<void>((resolve) => {
      res.on('data', (chunk: Buffer) => { if (String(chunk).includes(text)) resolve(); });
    });
    const tailnet = await opened({ Host: 'box.tail1.ts.net', 'X-Forwarded-For': '100.64.0.7', ...bearer(local) });
    const forwarded = await opened(bearer(remote));
    const here = await opened(bearer(local));
    let hereClosed = false;
    here.on('close', () => { hereClosed = true; });
    const endings = [ended(tailnet), ended(forwarded)];
    const heard = hears(here, 'still here');
    await store.update({ on: false });
    await Promise.all(endings);
    // This computer's stream is still open: what the server sends now reaches it.
    streams[2]!.write(': still here\n\n');
    await heard;
    expect(hereClosed).toBe(false);
    here.destroy();
  });
});

describe('logins get their scope from the pairing they came from', () => {
  it('the hestia command says: remote for another device, local for this computer’s browser; unsaid is local (the Mac app’s own pairing)', async () => {
    const { origin } = await start(false);
    auth.__setLocalToolTokenForTests('tool-token');
    const tool = { 'X-Hestia-Token': 'tool-token' };
    const scopeOf = async (body: unknown) => {
      const asked = await send(origin, '/api/auth/pairing-code', { method: 'POST', headers: tool, ...(body === undefined ? {} : { body }) });
      const paired = await send(origin, '/api/auth/pair', { method: 'POST', body: { code: (JSON.parse(asked.body) as { code: string }).code, device: 'X' } });
      const token = (JSON.parse(paired.body) as { token: string }).token;
      return auth.requestScope({ ...loopback(), headers: bearer(token) });
    };
    expect(await scopeOf({ scope: 'remote' })).toBe('remote');
    expect(await scopeOf({ scope: 'local' })).toBe('local');
    expect(await scopeOf(undefined)).toBe('local');
    expect((await send(origin, '/api/auth/pairing-code', { method: 'POST', headers: tool, body: { scope: 'everywhere' } })).status).toBe(400);
  });

  it('a password and a code another device gave out are remote; a local-only account is always local', async () => {
    const { origin } = await start(true);
    const login = await send(origin, '/api/auth/login', { method: 'POST', body: { username: 'alice', password: PASSWORD } });
    expect(auth.requestScope({ ...loopback(), headers: bearer((JSON.parse(login.body) as { token: string }).token) })).toBe('remote');
    const invited = auth.redeemPairingCode(pairing.issuePairingCode({ kind: 'invite', session: 'a'.repeat(64), device: 'Phone' }), 'Tablet')!;
    expect(auth.requestScope({ ...loopback(), headers: bearer(invited) })).toBe('remote');
    expect(auth.requestScope({ ...loopback(), headers: bearer(auth.issueSessionToken({ username: 'bot', localOnly: true }, { scope: 'remote' })) })).toBe('local');
  });
});

describe('GET/PUT /api/remote-control, behind the login', () => {
  it('this computer reads it off, with ways and devices, and turns it on; no login is 401', async () => {
    const { origin } = await start(false);
    expect((await send(origin, '/api/remote-control')).status).toBe(401);
    const local = auth.issueSessionToken(undefined, { scope: 'local', device: 'This Mac' });
    auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPhone' });
    const read = JSON.parse((await send(origin, '/api/remote-control', { headers: bearer(local) })).body);
    expect(read).toMatchObject({ version: 1, on: false, reachedBy: 'thisComputer', scope: 'local' });
    expect(read.ways.map((each: { way: string }) => each.way)).toEqual(['tailscale', 'lan', 'internet']);
    // Paused, not gone: the remote device is still listed (and can be removed); this computer's own login isn't.
    expect(read.devices.map((each: { device: string }) => each.device)).toEqual(['iPhone']);
    expect((await send(origin, '/api/remote-control', { method: 'PUT', headers: bearer(local), body: { on: 'yes' } })).status).toBe(400);
    const on = await send(origin, '/api/remote-control', { method: 'PUT', headers: bearer(local), body: { on: true } });
    expect(JSON.parse(on.body)).toMatchObject({ on: true });
    expect((await send(origin, '/api/health', { via: 'tailnet' })).status).toBe(200);
  });

  it('a remote device turning it off hears back, then is turned away; turned on again it is back (paused, not removed)', async () => {
    const { origin, store } = await start(true);
    const remote = auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPhone' });
    const read = JSON.parse((await send(origin, '/api/remote-control', { via: 'tailnet', headers: bearer(remote) })).body);
    expect(read).toMatchObject({ reachedBy: 'tailnet', scope: 'remote' });
    expect(read.devices).toEqual([expect.objectContaining({ device: 'iPhone', current: true })]);
    const off = await send(origin, '/api/remote-control', { via: 'tailnet', method: 'PUT', headers: bearer(remote), body: { on: false } });
    expect(off.status).toBe(200);
    expect(JSON.parse(off.body)).toMatchObject({ on: false });
    expect(code(await send(origin, '/api/auth/status', { via: 'tailnet', headers: bearer(remote) }))).toBe('remote_control_off');
    await store.update({ on: true });
    expect(JSON.parse((await send(origin, '/api/auth/status', { via: 'tailnet', headers: bearer(remote) })).body)).toMatchObject({ authenticated: true, scope: 'remote' });
  });

  it('a device added by another says by whom', async () => {
    const { origin } = await start(true);
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    auth.redeemPairingCode(pairing.issuePairingCode({ kind: 'invite', session: 'a'.repeat(64), device: 'Jen’s iPhone' }), 'iPad');
    const devices = JSON.parse((await send(origin, '/api/remote-control', { headers: bearer(local) })).body).devices;
    expect(devices).toEqual([expect.objectContaining({ device: 'iPad', addedBy: { device: 'Jen’s iPhone', at: expect.any(Number) } })]);
  });

  it('older apps: /api/host-access’s tailnet is remote control, and it is announced as remote_control and host_access', async () => {
    const { origin } = await start(false);
    const local = auth.issueSessionToken(undefined, { scope: 'local' });
    expect(JSON.parse((await send(origin, '/api/host-access', { headers: bearer(local) })).body)).toEqual({ version: 1, tailnet: false, localNetwork: false, reachedBy: 'thisComputer' });
    await send(origin, '/api/host-access', { method: 'PUT', headers: bearer(local), body: { tailnet: true } });
    expect(JSON.parse((await send(origin, '/api/remote-control', { headers: bearer(local) })).body).on).toBe(true);
    const meta = JSON.parse((await send(origin, '/api/meta', { headers: bearer(local) })).body) as { capabilities: string[] };
    expect(meta.capabilities).toEqual(expect.arrayContaining(['remote_control', 'host_access']));
  });
});

describe('能從哪裡連', () => {
  const RUNNING = { backendState: 'Running', version: '1.104.1', dnsName: 'box.tail1.ts.net', ipv4: ['100.64.0.1'], ipv6: [], certDomains: [] };
  const ways = (over: Partial<Parameters<Rc['remoteWays']>[0]> = {}) => rc.remoteWays({ ...NO_WAYS, ...over });

  it('Tailscale first: missing, off, running without serve or SSH, served here', async () => {
    expect((await ways())[0]).toEqual({ way: 'tailscale', ready: false, missing: 'tailscale_missing' });
    expect((await ways({ tailscaleStatus: async () => ({ ...RUNNING, backendState: 'Stopped' }) }))[0]?.missing).toBe('tailscale_off');
    expect((await ways({ tailscaleStatus: async () => RUNNING }))[0]?.missing).toBe('tailscale_unused');
    expect((await ways({ tailscaleStatus: async () => RUNNING, tailscaleServe: async () => quasarServe }))[0]).toEqual({ way: 'tailscale', ready: true, missing: null });
  });

  it('the local network and the internet go by SSH; the internet needs an address from outside', async () => {
    const sshOn = { banner: async () => ({ kind: 'banner' as const, text: 'SSH-2.0-OpenSSH_9.8' }) };
    expect((await ways()).slice(1)).toEqual([
      { way: 'lan', ready: false, missing: 'ssh_off' },
      { way: 'internet', ready: false, missing: 'no_address' },
    ]);
    expect((await ways({ remoteLoginSetting: false }))[1]?.missing).toBe('ssh_missing');
    expect((await ways({ ...sshOn, outsideAddress: async () => ({ host: 'home.example.com', port: 22 }) })).slice(1).every((each) => each.ready)).toBe(true);
    expect((await ways({ ...sshOn, tailscaleStatus: async () => RUNNING }))[0]?.ready).toBe(true);
  });
});

describe('「某某加了一台新裝置」', () => {
  it('a code another device gave out, used: every device that takes notifications is told; one this computer gave isn’t told', async () => {
    const sent = vi.fn(async () => {});
    const stop = rc.noticeDevicesAdded(sent);
    auth.redeemPairingCode(pairing.issuePairingCode({ kind: 'invite', session: 'a'.repeat(64), device: 'Jen’s iPhone' }), 'iPad');
    auth.redeemPairingCode(pairing.issuePairingCode(), 'Mac');
    stop();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ body: 'Jen’s iPhone 加了一台新裝置：iPad' }), { event: 'device.added' });
  });
});

describe('`hestia connect` asks first', () => {
  async function asked(on: boolean | null, answer: string, mode: 'ask' | 'turnOn' = 'ask', interactive = true) {
    const { ensureRemoteControl } = await import('../src/cli/remoteControlAsk.js');
    const lines: string[] = [];
    const turnOn = vi.fn(async () => ({ on: true }));
    const ask = vi.fn(async () => answer);
    const ok = await ensureRemoteControl({
      read: async () => (on === null ? null : { on }), turnOn, interactive, ask,
      out: (line) => lines.push(line), err: (line) => lines.push(line), commandName: 'hestia', user: 'me',
    }, mode);
    return { ok, turnOn, ask, lines };
  }

  it('on already, or a backend without it: goes on without asking', async () => {
    for (const on of [true, null]) {
      const run = await asked(on, '');
      expect(run.ok).toBe(true);
      expect(run.ask).not.toHaveBeenCalled();
    }
  });

  it('off: 「遠端控制未開啟，要開啟嗎？[Y/n]」 — Enter or y turns it on, n stops', async () => {
    const yes = await asked(false, '');
    expect(yes.ask).toHaveBeenCalledWith('  遠端控制未開啟，要開啟嗎？[Y/n] ');
    expect(yes.ok).toBe(true);
    expect(yes.turnOn).toHaveBeenCalled();
    const no = await asked(false, 'n');
    expect(no.ok).toBe(false);
    expect(no.turnOn).not.toHaveBeenCalled();
    expect(no.lines).toEqual(['  遠端控制仍未開啟，沒有產生 QR code。']);
  });

  it('off with nobody to ask: says where to turn it on and stops; `pair --json` turns it on', async () => {
    const quiet = await asked(false, '', 'ask', false);
    expect(quiet.ok).toBe(false);
    expect(quiet.lines[0]).toContain('設定 › 遠端控制');
    const json = await asked(false, '', 'turnOn', false);
    expect(json.ok).toBe(true);
    expect(json.turnOn).toHaveBeenCalled();
    expect(json.ask).not.toHaveBeenCalled();
  });
});

describe('the installer’s helper', () => {
  it('says missing, off or on, and turns it on', async () => {
    const run = (args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', path.join(process.cwd(), 'scripts/remote-control.ts'), ...args], { cwd: process.cwd(), timeout: 20_000 });
    expect((await run([stateDir, 'status'])).stdout.trim()).toBe('missing');
    await writeFile(file, JSON.stringify({ version: 1, on: false }));
    expect((await run([stateDir, 'status'])).stdout.trim()).toBe('off');
    await run([stateDir, 'on']);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, on: true });
    expect((await run([stateDir, 'status'])).stdout.trim()).toBe('on');
    await expect(run([stateDir])).rejects.toThrow();
  }, 40_000); // slow: runs the CLI as a child process several times
});
