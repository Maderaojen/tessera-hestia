import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from './cold-load.js';

// 本機模式: the backend serves the web build
// itself to the browser on this machine, and `hestia web`'s pairing code
// signs that browser in. A real server on a free port, asked with fetch.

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

const HEADERS_FILE = [
  '/*',
  "  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'",
  '  X-Frame-Options: DENY',
  '  X-Content-Type-Options: nosniff',
  '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
  '',
].join('\n');

let stateDir: string;
let webDir: string;
let servers: http.Server[] = [];

async function webBuild(dir: string): Promise<void> {
  await mkdir(path.join(dir, 'assets'), { recursive: true });
  await mkdir(path.join(dir, 'file-preview'), { recursive: true });
  await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Hestia</title><div id="app"></div>');
  await writeFile(path.join(dir, 'assets', 'index-abc123.js'), 'console.log("hestia")');
  await writeFile(path.join(dir, 'file-preview', 'frame.htm'), '<!doctype html><script>1</script>');
  await writeFile(path.join(dir, '_headers'), HEADERS_FILE);
}

// The server's first import is the slow part (transforming every route); once here, not in a test's time.
loadTheAppFirst();

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-local-web-'));
  // Under a dot folder, as an install is (~/.local/share/hestia/app/web).
  webDir = path.join(stateDir, '.local', 'web');
  await webBuild(webDir);
  process.env.HESTIA_STATE_DIR = stateDir;
  process.env.AUTH_USERNAME = 'alice';
  const auth = await import('../src/auth/index.js');
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword('correct-horse-battery-staple');
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  servers = [];
  delete process.env.HESTIA_STATE_DIR;
  delete process.env.AUTH_USERNAME;
  delete process.env.AUTH_PASSWORD_HASH;
  await rm(stateDir, { recursive: true, force: true });
});

// 能從哪裡連 isn't looked at here.
const NO_WAYS = {
  port: 0, tailscaleStatus: async () => null, tailscaleServe: async () => null, sshPort: async () => 22,
  banner: async () => ({ kind: 'refused' as const }), remoteLoginSetting: false, outsideAddress: async () => null,
};

/** The app as main.ts makes it, listening on 127.0.0.1 on a free port. */
async function start(options: { pages?: boolean; tailnet?: boolean } = {}): Promise<string> {
  const { createApp } = await import('../src/server.js');
  const { createLocalWeb } = await import('../src/local-web/index.js');
  const { openRemoteControlStore } = await import('../src/remote-control/index.js');
  const file = path.join(stateDir, 'remote-control.json');
  await writeFile(file, JSON.stringify({ version: 1, on: options.tailnet ?? false }));
  const store = await openRemoteControlStore({ file, earlier: async () => ({ tailnet: false, joining: false, unscopedLogins: 0 }) });
  const pages = options.pages === false ? null : createLocalWeb({ dir: webDir, control: () => store.current() });
  const app = createApp({ installId: () => 'install-1', pages, remoteControl: { store, ways: NO_WAYS } });
  const server = await new Promise<http.Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A GET with headers fetch won't send (Host), as tailscale serve relays it. */
function rawGet(origin: string, route: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  const { port } = new URL(origin);
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}

describe('the web pages, for the browser on this machine', () => {
  it('serves the app at / and at any of its routes, with the build’s own headers and no caching', async () => {
    const origin = await start();
    for (const route of ['/', '/login', '/projects/p1/sessions/s1']) {
      const res = await fetch(`${origin}${route}`);
      expect(res.status, route).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/html/);
      expect(await res.text()).toContain('<title>Hestia</title>');
      expect(res.headers.get('content-security-policy')).toBe("default-src 'self'; frame-ancestors 'none'");
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      // The Worker's own domain's, not the machine's name with all its ports.
      expect(res.headers.get('strict-transport-security')).toBeNull();
      expect(res.headers.get('cache-control')).toBe('no-cache');
    }
  });

  it('serves the built files, the hashed ones cached for good, and a missing file as a 404', async () => {
    const origin = await start();
    const asset = await fetch(`${origin}/assets/index-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toMatch(/javascript/);
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await fetch(`${origin}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${origin}/_headers`)).status).toBe(404);
  });

  it('gives the HTML preview’s frame its own policy, framable by the app', async () => {
    const { PREVIEW_FRAME_PATH, PREVIEW_FRAME_POLICY } = await import('../src/contract/webServing.js');
    const origin = await start();
    const res = await fetch(`${origin}${PREVIEW_FRAME_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(PREVIEW_FRAME_POLICY);
    expect(res.headers.get('x-frame-options')).toBeNull();
  });

  it('leaves /api as it was: health answers, an unknown path still asks for a login, not for the app', async () => {
    const origin = await start();
    const health = await fetch(`${origin}/api/health`);
    expect(health.status).toBe(200);
    expect(((await health.json()) as { ok: boolean }).ok).toBe(true);
    const unknown = await fetch(`${origin}/api/no-such-thing`);
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get('content-type')).toMatch(/json/);
  });

  it('serves nothing without a web build, as before', async () => {
    const origin = await start({ pages: false });
    expect((await fetch(`${origin}/`)).status).toBe(404);
    expect((await fetch(`${origin}/api/health`)).status).toBe(200);
  });

  it('refuses a page that only points its own name at 127.0.0.1 (DNS rebinding)', async () => {
    const origin = await start();
    const res = await rawGet(origin, '/', { Host: `evil.example:${new URL(origin).port}` });
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('Hestia</title>');
  });

  it('gives the tailnet no pages while remote control is off (only this computer), and pages once it is on', async () => {
    const relayed = { Host: 'box.tail1.ts.net', 'X-Forwarded-For': '100.64.0.7' };
    const refused = await rawGet(await start(), '/', relayed);
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body)).toMatchObject({ code: 'remote_control_off' });
    const opened = await rawGet(await start({ tailnet: true }), '/', relayed);
    expect(opened.status).toBe(200);
    expect(opened.body).toContain('<title>Hestia</title>');
    // Another relay that isn't the tailnet: never.
    expect((await rawGet(await start({ tailnet: true }), '/', { Host: 'box.example.com', 'X-Forwarded-For': '203.0.113.9' })).status).toBe(403);
  });

  it('checks the setting itself too, as it is now', async () => {
    const { createLocalWeb } = await import('../src/local-web/index.js');
    let access = { on: false };
    const { createApp } = await import('../src/server.js');
    const app = createApp({ installId: () => 'install-1', pages: createLocalWeb({ dir: webDir, control: () => access }) });
    const server = await new Promise<http.Server>((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    servers.push(server);
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const relayed = { Host: 'box.tail1.ts.net', 'X-Forwarded-For': '100.64.0.7' };
    expect((await rawGet(at, '/', relayed)).status).toBe(404);
    access = { on: true };
    expect((await rawGet(at, '/', relayed)).status).toBe(200);
  });

  it('signs the browser in with the pairing code `hestia web` gets, and the API answers it from the same origin', async () => {
    const { issueLocalToolToken } = await import('../src/auth/index.js');
    const tokenFile = path.join(stateDir, 'cli-token');
    await issueLocalToolToken(tokenFile);
    const origin = await start();
    const localToken = (await readFile(tokenFile, 'utf8')).trim();

    // Without the local tool token there is no code: the page alone gives nothing.
    expect((await fetch(`${origin}/api/auth/pairing-code`, { method: 'POST' })).status).toBe(401);
    const issued = await fetch(`${origin}/api/auth/pairing-code`, { method: 'POST', headers: { 'X-Hestia-Token': localToken } });
    const { code } = await issued.json() as { code: string };

    // What the page does with it (web lib/hosts addHostByPairing), from its own origin.
    const paired = await fetch(`${origin}/api/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ code, device: 'Mac · Safari' }) });
    expect(paired.status).toBe(200);
    const { token } = await paired.json() as { token: string };
    expect(token).toBeTruthy();
    const meta = await fetch(`${origin}/api/meta`, { headers: { Authorization: `Bearer ${token}`, Origin: origin } });
    expect(meta.status).toBe(200);
    // Used once.
    const again = await fetch(`${origin}/api/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    expect(again.status).toBe(401);
  });
});

describe('where the web build is', () => {
  it('is HESTIA_WEB_DIR when named, else <api>/web, else a checkout’s web/dist/client — only with an index.html', async () => {
    const { findWebDir } = await import('../src/local-web/index.js');
    const api = '/opt/hestia/api';
    const has = (...files: string[]) => (file: string) => files.includes(file);
    expect(findWebDir(api, undefined, has('/opt/hestia/api/web/index.html', '/opt/hestia/web/dist/client/index.html'))).toBe('/opt/hestia/api/web');
    expect(findWebDir(api, '  ', has('/opt/hestia/web/dist/client/index.html'))).toBe('/opt/hestia/web/dist/client');
    expect(findWebDir(api, '/srv/web', has('/srv/web/index.html', '/opt/hestia/api/web/index.html'))).toBe('/srv/web');
    expect(findWebDir(api, '/srv/web', has('/opt/hestia/api/web/index.html'))).toBeNull();
    expect(findWebDir(api, undefined, has())).toBeNull();
  });

  // The backend runs built (node dist/src/main.js) both in a checkout and in
  // the installed release bundle (~/.local/share/hestia/app): <api> is above
  // dist/, where the bundle's web/ and package.json are, not dist/ itself.
  it('looks beside the API’s own folder, whether it runs from src/ or built from dist/src/', async () => {
    const { apiDirOf } = await import('../src/config.js');
    expect(apiDirOf('/home/me/.local/share/hestia/app/dist/src')).toBe('/home/me/.local/share/hestia/app');
    expect(apiDirOf('/home/me/tessera-hestia/api/dist/src')).toBe('/home/me/tessera-hestia/api');
    expect(apiDirOf('/home/me/tessera-hestia/api/src')).toBe('/home/me/tessera-hestia/api');
    const { API_DIR } = await import('../src/config.js');
    expect(API_DIR).toBe(path.resolve(import.meta.dirname, '..'));
  });
});
