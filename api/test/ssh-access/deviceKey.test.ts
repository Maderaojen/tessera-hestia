import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTheAppFirst } from '../cold-load.js';
import type { SshDeviceKeyResponse } from '../../src/contract/sshAccess.js';
import type { DeviceKeyRouterDeps } from '../../src/ssh-access/deviceKeyRouter.js';
import { passwordLogin, sshdTestEntries } from '../../src/ssh-access/sshdInfo.js';

// 連線方式 › 加上 (docs/plans/connect-tightening.md 第 4 階段) on a real
// server: who may add a key (a remote login, remote control on), the line
// written by §3.3's rules (merged with one Hestia wrote before, every other
// line byte for byte), the host keys the device pins (the fingerprints
// ssh-keygen gives), the line taken back when the device is removed, the
// way in from outside saved in hestia connect's file, and whether sshd
// takes a password. Every SSH file is under a temporary folder, never ~/.ssh.

vi.mock('../../src/tmux.js', () => ({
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

const PHONE = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJhX2VybVRXe2xun4hFTTx/w5QMT4Up2B7e6/FphBP6p phone';
const PHONE_BODY = PHONE.split(' ').slice(0, 2).join(' ');
const OTHER = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB+Nh/1mdBbj0I7hdK8Fjs2R7PwuE0nSp53W/r8qClpq other';
const HESTIA_PORT = 4792;
const FORWARD_PORT = 14792;
const OTHER_PORT = 4791;
const NOW = new Date('2026-11-16T08:00:00Z');

type Auth = typeof import('../../src/auth/index.js');

let dir: string;
let sshDir: string;
let hostKeyDir: string;
let stateDir: string;
let auth: Auth;
let pairing: typeof import('../../src/auth/pairing.js');
let servers: http.Server[] = [];
const stops: (() => void)[] = [];

loadTheAppFirst();

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-device-key-'));
  sshDir = path.join(dir, 'home', '.ssh');
  hostKeyDir = path.join(dir, 'etc-ssh');
  stateDir = path.join(dir, 'state');
  await mkdir(hostKeyDir, { recursive: true });
  await mkdir(path.dirname(sshDir), { recursive: true });
  await mkdir(stateDir, { recursive: true });
  // A host key of its own, as /etc/ssh/ssh_host_ed25519_key.pub would hold it.
  const { publicKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const name = Buffer.from('ssh-ed25519');
  const blob = Buffer.concat([Buffer.from([0, 0, 0, name.length]), name, Buffer.from([0, 0, 0, raw.length]), raw]);
  await writeFile(path.join(hostKeyDir, 'ssh_host_ed25519_key.pub'), `ssh-ed25519 ${blob.toString('base64')} root@box\n`);
  await writeFile(path.join(dir, 'sshd_config'), 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n');
  vi.resetModules();
  process.env.HESTIA_STATE_DIR = stateDir;
  process.env.AUTH_USERNAME = 'alice';
  auth = await import('../../src/auth/index.js');
  pairing = await import('../../src/auth/pairing.js');
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword('correct-horse-battery-staple');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })));
  servers = [];
  stops.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
  await auth.__sessionTokensWrittenForTests();
  delete process.env.HESTIA_STATE_DIR;
  delete process.env.AUTH_USERNAME;
  delete process.env.AUTH_PASSWORD_HASH;
  await rm(dir, { recursive: true, force: true });
});

const keysFile = () => path.join(sshDir, 'authorized_keys');
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function start(options: { on?: boolean; banner?: 'banner' | 'refused'; sshdTest?: string | null; forward?: number } = {}) {
  const rc = await import('../../src/remote-control/index.js');
  const control = path.join(stateDir, 'remote-control.json');
  await writeFile(control, JSON.stringify({ version: 1, on: options.on ?? true }));
  const store = await rc.openRemoteControlStore({ file: control, earlier: async () => ({ tailnet: false, joining: false, unscopedLogins: 0 }), log: () => {}, warn: () => {} });
  const { fileDeviceKeyStore } = await import('../../src/ssh-access/deviceKeys.js');
  const { readOutsideAddress, writeOutsideAddress } = await import('../../src/ssh-access/outsideAddress.js');
  const outsideFile = path.join(stateDir, 'ssh-outside.json');
  const { createApp } = await import('../../src/server.js');
  const { takeBackRevokedLogins } = await import('../../src/ssh-access/deviceKeyRouter.js');
  const uid = os.userInfo().uid;
  const sshDevices: DeviceKeyRouterDeps = {
    uid, username: 'alice', home: path.dirname(sshDir), files: { sshDir, uid },
    hestiaPort: HESTIA_PORT, forwardPort: () => options.forward ?? FORWARD_PORT, listenerPort: options.forward ?? FORWARD_PORT, commandName: 'hestia-dev', scheme: 'hestia-dev',
    remoteLoginSetting: true, sshdConfigPath: path.join(dir, 'sshd_config'), hostKeyDir,
    now: () => NOW,
    banner: async () => (options.banner === 'refused' ? { kind: 'refused' } : { kind: 'banner', text: 'SSH-2.0-OpenSSH_9.9' }),
    tailscaleStatus: async () => ({ backendState: 'Running', dnsName: 'box.tail1.ts.net', ipv4: ['100.101.102.103'] }) as never,
    localAddresses: () => ['192.168.50.144', 'box'],
    outsideAddress: () => readOutsideAddress(outsideFile),
    store: fileDeviceKeyStore(path.join(stateDir, 'ssh-device-keys.json')),
    sshdTest: async () => options.sshdTest ?? null,
    remoteControlOn: () => store.current().on,
    saveOutsideAddress: (endpoint) => writeOutsideAddress(outsideFile, endpoint),
    log: () => {},
  };
  const app = createApp({
    installId: () => 'install-1',
    remoteControl: { store, ways: { port: HESTIA_PORT, tailscaleStatus: async () => null, tailscaleServe: async () => null, sshPort: async () => 22, banner: async () => ({ kind: 'refused' as const }), remoteLoginSetting: true, outsideAddress: async () => null } },
    sshDevices,
  });
  stops.push(takeBackRevokedLogins(sshDevices, () => {}));
  const { markSshForwardServer } = await import('../../src/ssh-forward/listener.js');
  const listen = (ssh: boolean) => new Promise<http.Server>((resolve) => {
    const made = http.createServer(app);
    if (ssh) markSshForwardServer(made);
    const listening = made.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const server = await listen(false);
  // The SSH listener main.ts opens beside the API's port (ssh-forward/listener.ts).
  const sshListener = await listen(true);
  servers.push(server, sshListener);
  const originOf = (each: http.Server) => `http://127.0.0.1:${(each.address() as AddressInfo).port}`;
  return { origin: originOf(server), ssh: originOf(sshListener), store, outsideFile };
}

type Reply = { status: number; json: Record<string, unknown> };
/** From the tailnet (tailscale serve's headers), as the phone on Tailscale sends it. */
function send(origin: string, route: string, options: { method?: string; headers?: Record<string, string>; body?: unknown; via?: 'tailnet' | 'here' } = {}): Promise<Reply> {
  // 'here' to the SSH listener's origin is what sshd sends: loopback, no forwarding headers.
  const { port } = new URL(origin);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const relay = (options.via ?? 'tailnet') === 'tailnet' ? { Host: 'box.tail1.ts.net', 'X-Forwarded-For': '100.64.0.7' } : { Host: `127.0.0.1:${port}` };
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: route, method: options.method ?? 'GET',
      headers: { ...relay, ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}), ...options.headers },
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: body ? JSON.parse(body) as Record<string, unknown> : {} }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const addKey = (origin: string, token: string, publicKey = PHONE) => send(origin, '/api/ssh-access/device-key', { method: 'POST', headers: bearer(token), body: { publicKey, label: 'iPhone 16' } });

describe('who may add a key', () => {
  it('a remote login on the tailnet, remote control on: the restricted line, and what the device saves', async () => {
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPhone 16' });
    const reply = await addKey(origin, phone);
    expect(reply.status).toBe(200);
    const answer = reply.json as unknown as SshDeviceKeyResponse;
    expect(answer).toMatchObject({ version: 1, result: 'added', username: 'alice', sshPort: 22, hestiaPort: HESTIA_PORT, forwardPort: FORWARD_PORT, outside: null, passwordAuth: false });
    expect(answer.addresses).toEqual(['192.168.50.144', 'box.tail1.ts.net', 'box', '100.101.102.103']);
    // Both ports until the device has shown it forwards to the SSH listener.
    expect(await readFile(keysFile(), 'utf8')).toBe(`restrict,port-forwarding,command="/usr/bin/false",permitlisten="127.0.0.1:1",permitopen="127.0.0.1:${HESTIA_PORT}",permitopen="127.0.0.1:${FORWARD_PORT}" ${PHONE_BODY} iPhone-16\n`);
  });

  it('the host keys are whole, and their fingerprints are the ones ssh-keygen gives', async () => {
    const { origin } = await start();
    const answer = (await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }))).json as unknown as SshDeviceKeyResponse;
    const pub = path.join(hostKeyDir, 'ssh_host_ed25519_key.pub');
    const fingerprint = execFileSync('ssh-keygen', ['-lf', pub], { encoding: 'utf8' }).split(' ')[1];
    expect(answer.hostKeys).toEqual([{ algorithm: 'ssh-ed25519', publicKey: (await readFile(pub, 'utf8')).split(' ')[1], fingerprint }]);
  });

  it('remote control off: turned away, nothing written', async () => {
    const { origin } = await start({ on: false });
    const reply = await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }));
    expect(reply.status).toBe(403);
    expect(reply.json.code).toBe('remote_control_off');
    await expect(readFile(keysFile(), 'utf8')).rejects.toThrow();
  });

  it('remote control turned off after the gate let the request in: still refused here', async () => {
    const { origin, store } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    // The gate re-reads the file at most every two seconds; the route asks the store itself.
    vi.spyOn(store, 'current').mockReturnValueOnce({ on: true }).mockReturnValue({ on: false });
    const reply = await addKey(origin, phone);
    expect(reply.status).toBe(403);
    expect(reply.json.code).toBe('remote_control_off');
  });

  it('a local login (this computer) and no login at all: no key', async () => {
    const { origin } = await start();
    const local = await send(origin, '/api/ssh-access/device-key', { method: 'POST', via: 'here', headers: bearer(auth.issueSessionToken(undefined, { scope: 'local' })), body: { publicKey: PHONE } });
    expect(local.status).toBe(403);
    expect(local.json.code).toBe('ssh_needs_remote_login');
    const none = await send(origin, '/api/ssh-access/device-key', { method: 'POST', via: 'here', body: { publicKey: PHONE } });
    expect(none.status).toBe(401);
    await expect(readFile(keysFile(), 'utf8')).rejects.toThrow();
  });

  it('SSH off on this computer (macOS 遠端登入): said as ssh_off, nothing written', async () => {
    const { origin } = await start({ banner: 'refused' });
    const reply = await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }));
    expect(reply.status).toBe(409);
    expect(reply.json).toMatchObject({ code: 'ssh_unavailable', params: { reason: 'ssh_off', command: 'hestia-dev' } });
    await expect(readFile(keysFile(), 'utf8')).rejects.toThrow();
  });

  it('not a key: 400', async () => {
    const { origin } = await start();
    const reply = await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }), 'ssh-ed25519 nope');
    expect(reply.status).toBe(400);
  });
});

describe('authorized_keys (§3.3)', () => {
  const before = `# mine\r\n${OTHER}\r\n\r\nrestrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:${OTHER_PORT}" ${PHONE_BODY} phone-prod\r\nssh-rsa AAAA last-no-newline`;

  it('merges with the line Hestia wrote for the other install; every other line byte for byte', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(keysFile(), before, { mode: 0o600 });
    const { origin } = await start();
    const reply = await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }));
    expect(reply.json.result).toBe('merged');
    const after = await readFile(keysFile(), 'utf8');
    expect(after).toBe(before.replace(`permitopen="127.0.0.1:${OTHER_PORT}" `, `permitopen="127.0.0.1:${OTHER_PORT}",permitlisten="127.0.0.1:1",permitopen="127.0.0.1:${HESTIA_PORT}",permitopen="127.0.0.1:${FORWARD_PORT}" `));
  });

  it('the key there without restrictions: left alone, said as a conflict', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(keysFile(), `${PHONE}\n`, { mode: 0o600 });
    const { origin } = await start();
    const reply = await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }));
    expect(reply.status).toBe(409);
    expect(reply.json.code).toBe('ssh_key_conflict');
    expect(await readFile(keysFile(), 'utf8')).toBe(`${PHONE}\n`);
  });

  it('a file group can write: not written, with the chmod to type', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(keysFile(), `${OTHER}\n`, { mode: 0o660 });
    const { chmod } = await import('node:fs/promises');
    await chmod(keysFile(), 0o660);
    const { origin } = await start();
    const reply = await addKey(origin, auth.issueSessionToken(undefined, { scope: 'remote' }));
    expect(reply.status).toBe(500);
    expect(reply.json.code).toBe('ssh_key_unwritable');
    expect((reply.json.params as Record<string, string>).chmod).toContain('chmod');
    expect(await readFile(keysFile(), 'utf8')).toBe(`${OTHER}\n`);
  });
});

describe('removing the device takes its line back', () => {
  it('移除 in 已配對的裝置: the line goes, the rest stays byte for byte', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(keysFile(), `# mine\n${OTHER}\n`, { mode: 0o600 });
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPhone' });
    const owner = auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPad' });
    await addKey(origin, phone);
    const id = auth.listPairedDevices(null).find((each) => each.device === 'iPhone')!.id;
    expect((await send(origin, `/api/auth/sessions/${id}`, { method: 'DELETE', headers: bearer(owner) })).status).toBe(200);
    // Taken back after the reply, the line first and its record after it: both waited for (a busy host
    // read the record in between, 2026-11-20).
    await vi.waitFor(async () => {
      expect(await readFile(keysFile(), 'utf8')).toBe(`# mine\n${OTHER}\n`);
      expect(JSON.parse(await readFile(path.join(stateDir, 'ssh-device-keys.json'), 'utf8'))).toEqual({ version: 1, keys: [] });
    });
  });

  it('the device removing it itself (連線方式 › 移除): only this install’s port goes from a shared line', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(keysFile(), `restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:${OTHER_PORT}" ${PHONE_BODY} phone-prod\n`, { mode: 0o600 });
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    await addKey(origin, phone);
    const reply = await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone) });
    expect(reply.json).toEqual({ removed: 1 });
    // Listening stays closed: it is for the key, not one install.
    expect(await readFile(keysFile(), 'utf8')).toBe(`restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:${OTHER_PORT}",permitlisten="127.0.0.1:1" ${PHONE_BODY} phone-prod\n`);
  });

  it('a line someone changed by hand since is left alone', async () => {
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    await addKey(origin, phone);
    await writeFile(keysFile(), `${PHONE}\n`);
    expect((await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone) })).json).toEqual({ removed: 0 });
    expect(await readFile(keysFile(), 'utf8')).toBe(`${PHONE}\n`);
  });

  it('a way added by a QR code (no record): the device names its key, and only that line goes', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(keysFile(), `${OTHER}\nrestrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:${HESTIA_PORT}" ${PHONE_BODY} phone\n`, { mode: 0o600 });
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    const first = await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone), body: { publicKey: PHONE } });
    expect([first.status, first.json]).toEqual([200, { removed: 1 }]);
    expect(await readFile(keysFile(), 'utf8')).toBe(`${OTHER}\n`);
    // Named again, a key Hestia didn't write that way is left alone.
    expect((await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone), body: { publicKey: OTHER } })).json).toEqual({ removed: 0 });
    expect(await readFile(keysFile(), 'utf8')).toBe(`${OTHER}\n`);
  });

  it('another device’s line is never touched', async () => {
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    const tablet = auth.issueSessionToken(undefined, { scope: 'remote' });
    await addKey(origin, phone);
    await addKey(origin, tablet, OTHER);
    await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone) });
    const left = await readFile(keysFile(), 'utf8');
    expect(left).not.toContain(PHONE_BODY);
    expect(left).toContain(OTHER.split(' ')[1]);
  });
});

describe('moving a device to the SSH listener (docs/specs/ssh-servers.md §3.3 經 SSH 轉送的請求)', () => {
  const both = `restrict,port-forwarding,command="/usr/bin/false",permitlisten="127.0.0.1:1",permitopen="127.0.0.1:${HESTIA_PORT}",permitopen="127.0.0.1:${FORWARD_PORT}" ${PHONE_BODY} iPhone-16\n`;
  const moved = `restrict,port-forwarding,command="/usr/bin/false",permitlisten="127.0.0.1:1",permitopen="127.0.0.1:${FORWARD_PORT}" ${PHONE_BODY} iPhone-16\n`;
  const used = (origin: string, token: string, publicKey = PHONE) => send(origin, '/api/ssh-access/forward-used', { method: 'POST', via: 'here', headers: bearer(token), body: { publicKey } });

  it('only once the device says so from the SSH listener: its line keeps only that port', async () => {
    const { origin, ssh, store } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote', device: 'iPhone 16' });
    await addKey(origin, phone);
    expect(await readFile(keysFile(), 'utf8')).toBe(both);
    // From the API's own port (an app that hasn't moved, or this computer): nothing changes.
    expect((await used(origin, phone)).json).toEqual({ result: 'not_forwarded' });
    expect((await send(origin, '/api/ssh-access/forward-used', { method: 'POST', headers: bearer(phone), body: { publicKey: PHONE } })).json).toEqual({ result: 'not_forwarded' });
    expect(await readFile(keysFile(), 'utf8')).toBe(both);
    // Through the SSH listener (remote control on): narrowed, once.
    expect((await used(ssh, phone)).json).toEqual({ result: 'narrowed' });
    expect(await readFile(keysFile(), 'utf8')).toBe(moved);
    expect((await used(ssh, phone)).json).toEqual({ result: 'already' });
    // With remote control off the listener lets nothing in, this included.
    await store.update({ on: false });
    expect((await used(ssh, phone)).status).toBe(403);
  });

  it('a line without the listener’s port yet is not narrowed (the device would be left with no way in)', async () => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    const old = `restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:${HESTIA_PORT}" ${PHONE_BODY} phone\n`;
    await writeFile(keysFile(), old, { mode: 0o600 });
    const { ssh } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    expect((await used(ssh, phone)).json).toEqual({ result: 'not_ready' });
    expect(await readFile(keysFile(), 'utf8')).toBe(old);
    expect((await used(ssh, phone, OTHER)).json).toEqual({ result: 'absent' });
    expect((await send(ssh, '/api/ssh-access/forward-used', { method: 'POST', via: 'here', headers: bearer(phone), body: { publicKey: 'nope' } })).status).toBe(400);
  });

  it('a listener on a port of its own (HESTIA_SSH_FORWARD_PORT): a device taken back loses that one too', async () => {
    const { origin } = await start({ forward: 8157 });
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    await addKey(origin, phone);
    expect(await readFile(keysFile(), 'utf8')).toContain('permitopen="127.0.0.1:8157"');
    expect((await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone) })).json).toEqual({ removed: 1 });
    expect(await readFile(keysFile(), 'utf8')).toBe('');
  });

  it('a device taken back loses both ports, moved or not', async () => {
    const { origin, ssh } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    await addKey(origin, phone);
    await used(ssh, phone);
    expect((await send(origin, '/api/ssh-access/device-key', { method: 'DELETE', headers: bearer(phone) })).json).toEqual({ removed: 1 });
    expect(await readFile(keysFile(), 'utf8')).toBe('');
  });
});

describe('every way a login ends takes its line back', () => {
  // Taken back is both: the line out of authorized_keys, then its record out of the state file. The
  // two are written one after the other, so a busy host can be between them (2026-12-09, the nightly
  // on pulsar: the record read a moment early, and the test's folder removed under the record's write).
  const record = async () => JSON.parse(await readFile(path.join(stateDir, 'ssh-device-keys.json'), 'utf8').catch(() => '{"version":1,"keys":[]}'));
  const lineGone = async () => vi.waitFor(async () => {
    expect(await readFile(keysFile(), 'utf8')).not.toContain(PHONE_BODY);
    expect((await record()).keys).toEqual([]);
  }, { timeout: 5000 });

  it('a used code taken back (hestia pair, the invite, push and approval codes)', async () => {
    const { origin } = await start();
    const code = pairing.issuePairingCode(undefined, 'remote');
    const phone = auth.redeemPairingCode(code, 'iPhone')!;
    expect((await addKey(origin, phone)).status).toBe(200);
    expect(auth.revokePairing(code)).toBe(true);
    await lineGone();
  });

  it('a login that lapsed, found by the sweep', async () => {
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    expect((await addKey(origin, phone)).status).toBe(200);
    auth.sweepExpiredLogins(Date.now() + 31 * 24 * 60 * 60_000);
    await lineGone();
  });

  it('a device the removed one let in goes with it, line and all', async () => {
    const { origin } = await start();
    const owner = auth.issueSessionToken(undefined, { scope: 'remote', device: 'Mac' });
    const thief = auth.issueSessionToken(undefined, { scope: 'remote', device: 'stolen' });
    const granter = auth.granterForRequest({ socket: {}, headers: bearer(thief) })!;
    const second = auth.redeemPairingCode(pairing.issuePairingCode({ kind: 'invite', ...granter }, 'remote'), 'second')!;
    expect((await addKey(origin, second)).status).toBe(200);
    const id = auth.listPairedDevices(null).find((each) => each.device === 'stolen')!.id;
    expect((await send(origin, `/api/auth/sessions/${id}`, { method: 'DELETE', headers: bearer(owner) })).status).toBe(200);
    await lineGone();
    expect(auth.isValidToken(second)).toBe(false);
  });

  it('when wired at startup, a line whose login ended while nothing listened goes', async () => {
    const { origin } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    expect((await addKey(origin, phone)).status).toBe(200);
    // Nothing listening while it ends (a restart after a password change).
    stops.splice(0).forEach((stop) => stop());
    auth.revokeToken(phone);
    expect(await readFile(keysFile(), 'utf8')).toContain(PHONE_BODY);
    const { fileDeviceKeyStore } = await import('../../src/ssh-access/deviceKeys.js');
    const { takeBackRevokedLogins } = await import('../../src/ssh-access/deviceKeyRouter.js');
    const uid = os.userInfo().uid;
    stops.push(takeBackRevokedLogins({
      uid, username: 'alice', home: path.dirname(sshDir), files: { sshDir, uid }, hestiaPort: HESTIA_PORT, forwardPort: () => FORWARD_PORT, commandName: 'hestia-dev', scheme: 'hestia-dev',
      remoteLoginSetting: true, sshdConfigPath: path.join(dir, 'sshd_config'), hostKeyDir, now: () => NOW,
      banner: async () => ({ kind: 'refused' }), tailscaleStatus: async () => null, localAddresses: () => [], outsideAddress: async () => null,
      store: fileDeviceKeyStore(path.join(stateDir, 'ssh-device-keys.json')), sshdTest: async () => null,
    } as never, () => {}));
    await lineGone();
    expect(await record()).toEqual({ version: 1, keys: [] });
  });
});

describe('the way in from outside and what the page reads', () => {
  it('saved in hestia connect --outside’s file, read back, forgotten with null', async () => {
    const { origin, outsideFile } = await start();
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    expect((await send(origin, '/api/ssh-access/outside', { method: 'PUT', headers: bearer(phone), body: { address: 'home.example.com:2222' } })).json).toEqual({ outside: { host: 'home.example.com', port: 2222 } });
    expect(JSON.parse(await readFile(outsideFile, 'utf8'))).toMatchObject({ version: 1, host: 'home.example.com', port: 2222 });
    expect((await send(origin, '/api/ssh-access/device', { headers: bearer(phone) })).json).toEqual({ version: 1, outside: { host: 'home.example.com', port: 2222 }, passwordAuth: false, forwardPort: FORWARD_PORT });
    expect((await addKey(origin, phone)).json.outside).toEqual({ host: 'home.example.com', port: 2222 });
    expect((await send(origin, '/api/ssh-access/outside', { method: 'PUT', headers: bearer(phone), body: { address: null } })).json).toEqual({ outside: null });
    await expect(readFile(outsideFile, 'utf8')).rejects.toThrow();
  });

  it('an address that isn’t one: 400 invalid_ssh_address, nothing saved', async () => {
    const { origin, outsideFile } = await start();
    const reply = await send(origin, '/api/ssh-access/outside', { method: 'PUT', headers: bearer(auth.issueSessionToken(undefined, { scope: 'remote' })), body: { address: 'not an address' } });
    expect(reply.status).toBe(400);
    expect(reply.json.code).toBe('invalid_ssh_address');
    await expect(readFile(outsideFile, 'utf8')).rejects.toThrow();
  });
});

describe('whether sshd takes a password', () => {
  it('sshd -T’s answer first', async () => {
    const { origin } = await start({ sshdTest: 'port 22\npasswordauthentication yes\nkbdinteractiveauthentication no\nusepam yes\n' });
    expect((await send(origin, '/api/ssh-access/device', { headers: bearer(auth.issueSessionToken(undefined, { scope: 'remote' })) })).json.passwordAuth).toBe(true);
  });

  it('sshd_config with OpenSSH’s defaults for what it leaves out', () => {
    expect(passwordLogin([])).toBe(true);
    expect(passwordLogin([['passwordauthentication', 'no']])).toBe(false);
    expect(passwordLogin([['passwordauthentication', 'no'], ['kbdinteractiveauthentication', 'no']])).toBe(false);
    expect(passwordLogin([['passwordauthentication', 'no'], ['usepam', 'yes']])).toBe(true);
    expect(passwordLogin([['passwordauthentication', 'no'], ['challengeresponseauthentication', 'no'], ['usepam', 'yes']])).toBe(false);
    expect(passwordLogin([['passwordauthentication', 'No'], ['passwordauthentication', 'yes'], ['kbdinteractiveauthentication', 'no']])).toBe(false);
  });

  it('nothing readable: null, not a guess', () => {
    expect(passwordLogin(null)).toBeNull();
    expect(sshdTestEntries(null)).toBeNull();
    expect(sshdTestEntries('sshd: no hostkeys available -- exiting.\n')).toBeNull();
  });
});

describe('the records file', () => {
  const record = { login: 'l1', type: 'ssh-ed25519', base64: 'AAAA', port: 4792, addedAt: '2026-11-16T00:00:00.000Z' };
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-device-keys-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('one it can’t read is never written over: every other device’s record stays', async () => {
    const { fileDeviceKeyStore } = await import('../../src/ssh-access/deviceKeys.js');
    const file = path.join(dir, 'ssh-device-keys.json');
    const garbled = '{"version":1,"keys":[{"login":"other"';
    await writeFile(file, garbled);
    const store = fileDeviceKeyStore(file);
    await expect(store.update((records) => ({ next: [...records, record], result: null }))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(garbled);
  });

  it('a newer version’s file is left alone too', async () => {
    const { fileDeviceKeyStore } = await import('../../src/ssh-access/deviceKeys.js');
    const file = path.join(dir, 'ssh-device-keys.json');
    const newer = JSON.stringify({ version: 99, keys: [] });
    await writeFile(file, newer);
    await expect(fileDeviceKeyStore(file).update((records) => ({ next: [...records, record], result: null }))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(newer);
  });

  it('no file yet: empty, and the first record is written owner-only', async () => {
    const { fileDeviceKeyStore } = await import('../../src/ssh-access/deviceKeys.js');
    const file = path.join(dir, 'nested', 'ssh-device-keys.json');
    const store = fileDeviceKeyStore(file);
    expect(await store.list()).toEqual([]);
    await store.update((records) => ({ next: [...records, record], result: null }));
    expect(await fileDeviceKeyStore(file).list()).toEqual([record]);
    const { stat } = await import('node:fs/promises');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});
