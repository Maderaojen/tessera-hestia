import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// What each QR code holds, as drawn.
const drawn = vi.hoisted(() => [] as string[]);
vi.mock('../../src/cli/terminalQr.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/cli/terminalQr.js')>();
  return { terminalQr: (text: string, options: { color: boolean }) => { drawn.push(text); return real.terminalQr(text, options); } };
});

import { connect, type ConnectDeps, type PairingCodeStatus } from '../../src/cli/connect.js';
import { parseConnectLink, sshAuthorizeMacInput, type ConnectLink, type SshAuthorizeLink, type SshEndpoint } from '../../src/contract/index.js';

// hestia connect in a temporary HOME, with a fake API (pairing codes kept in
// a map) and no sshd: the URL half, the SSH half, both, neither, and one QR
// code letting one phone in.

const PHONE = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJhX2VybVRXe2xun4hFTTx/w5QMT4Up2B7e6/FphBP6p phone';
const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB+Nh/1mdBbj0I7hdK8Fjs2R7PwuE0nSp53W/r8qClpq root@host';

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'hestia-connect-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

type Harness = {
  deps: ConnectDeps;
  out: string[];
  codes: Map<string, PairingCodeStatus>;
  cancelled: string[];
  answer: (yes: boolean) => void;
  asked: Promise<string>;
  keysFile: () => string | null;
};

function harness(overrides: Partial<ConnectDeps> = {}): Harness {
  const out: string[] = [];
  const hostKeyDir = path.join(home, 'etc-ssh');
  mkdirSync(hostKeyDir, { recursive: true });
  writeFileSync(path.join(hostKeyDir, 'ssh_host_ed25519_key.pub'), `${HOST_KEY}\n`);
  const files = { sshDir: path.join(home, '.ssh'), uid: process.getuid!() };
  const codes = new Map<string, PairingCodeStatus>();
  const cancelled: string[] = [];
  let issued = 0;
  let outside: SshEndpoint | null = null;
  let answer: (yes: boolean) => void = () => {};
  let markAsked: (question: string) => void = () => {};
  const asked = new Promise<string>((resolve) => { markAsked = resolve; });
  const issue = () => {
    const code = `CODE${++issued}`;
    codes.set(code, { status: 'pending', expiresInMs: 180_000 });
    return code;
  };
  const deps: ConnectDeps = {
    uid: process.getuid!(),
    username: 'jen',
    home,
    files,
    hestiaPort: 4792,
    forwardPort: () => 14792,
    commandName: 'hestia-dev',
    scheme: 'hestia-dev',
    remoteLoginSetting: false,
    sshdConfigPath: path.join(hostKeyDir, 'sshd_config'),
    hostKeyDir,
    now: () => new Date(),
    out: (line) => out.push(line),
    interactive: true,
    confirm: (question, signal) => new Promise((resolve) => {
      answer = resolve;
      signal.addEventListener('abort', () => resolve(false));
      markAsked(question);
    }),
    banner: async () => ({ kind: 'banner', text: 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13' }),
    tailscaleStatus: async () => ({ backendState: 'Running', version: '1.104.1', dnsName: 'quasar.tail1.ts.net', ipv4: ['100.64.0.1'], ipv6: ['fd7a::1'], certDomains: [] }),
    localAddresses: () => ['quasar'],
    outsideAddress: async () => outside,
    saveOutsideAddress: async (endpoint) => { outside = endpoint; },
    issuePairingCode: async () => issue(),
    onInterrupt: () => () => {},
    envUrl: 'https://quasar.tail1.ts.net:8443',
    envLinkKind: undefined,
    frontendOrigin: 'https://hestia.example.com',
    hostName: 'quasar',
    newPairingCode: async () => ({ code: issue(), expiresInMs: 180_000 }),
    pairingStatus: async (code) => codes.get(code) ?? { status: 'expired' },
    cancelPairingCode: async (code) => {
      cancelled.push(code);
      if (codes.get(code)?.status === 'pending') codes.set(code, { status: 'expired' });
    },
    revokePairing: async () => true,
    status: () => {},
    ask: async () => '',
    // The command's own clock is `now` (fixed here): a poll's wait only yields.
    sleep: () => new Promise((resolve) => setImmediate(resolve)),
    columns: 120,
    ...overrides,
  };
  return {
    deps,
    out,
    codes,
    cancelled,
    answer: (yes) => answer(yes),
    asked,
    keysFile: () => {
      const file = path.join(files.sshDir, 'authorized_keys');
      return existsSync(file) ? readFileSync(file, 'utf8') : null;
    },
  };
}

/** The text the command printed to paste (the "or paste" line), read back. */
function printedLink(h: Harness): Promise<ConnectLink> {
  return vi.waitFor(() => {
    const line = h.out.join('\n').split('\n').find((each) => each.includes('HESTIA/'));
    if (!line) throw new Error(`no link printed:\n${h.out.join('\n')}`);
    return parseConnectLink(line.slice(line.indexOf('HESTIA/')))!;
  }, { timeout: 2_000, interval: 10 });
}

function signed(link: SshAuthorizeLink) {
  const label = 'hestia-iPhone';
  return { publicKey: PHONE, label, mac: createHmac('sha256', Buffer.from(link.secret, 'base64url')).update(sshAuthorizeMacInput(PHONE, label)).digest('base64url') };
}

describe('hestia connect', () => {
  beforeEach(() => { drawn.length = 0; });

  // docs/reviews/2026-11-17-security-round3.md 自訂 scheme 連結帶秘密: a
  // hestia:// link opens whichever app registers the scheme, which then
  // holds the pairing code and the SSH secrets. Neither the QR code nor the
  // line to paste is a link anything opens; Hestia's own scanner reads it.
  it('neither the QR code nor the text to paste is a link the system would hand to an app', async () => {
    const h = harness();
    const run = connect([], h.deps);
    const link = await printedLink(h);
    expect(link.url?.code).toBe('CODE1');
    expect(link.ssh?.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(drawn).toHaveLength(1);
    expect(parseConnectLink(drawn[0]!)).toEqual(link);
    for (const text of [drawn[0]!, h.out.join('\n')]) expect(text).not.toContain('://');
    expect(() => new URL(drawn[0]!)).toThrow();
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: 'iPhone' });
    expect(await run).toBe(0);
  });

  it('one QR code with both halves; the phone comes in by the URL, the SSH half closes and leaves nothing behind', async () => {
    const h = harness();
    const run = connect([], h.deps);
    const link = await printedLink(h);
    expect(link.url).toEqual({ backendUrl: 'https://quasar.tail1.ts.net:8443', code: 'CODE1' });
    expect(link.ssh).toMatchObject({ username: 'jen', addresses: ['quasar', 'quasar.tail1.ts.net'], hestiaPort: 4792 });
    expect(h.keysFile()).toMatch(/hestia-authorize-/);

    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: 'iPhone · Hestia Dev' });
    expect(await run).toBe(0);
    expect(h.out.join('\n')).toContain('✓ iPhone · Hestia Dev 已連上 quasar');
    // The one-time line is gone, and nothing else was written.
    expect(h.keysFile()).toBe('');
    // The listener is closed.
    await expect(fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: '{}' })).rejects.toThrow();
  });

  it('a request over SSH takes the QR code’s pairing code back; after y the phone gets a new one', async () => {
    const h = harness();
    const run = connect([], h.deps);
    const link = await printedLink(h);
    const response = fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: JSON.stringify(signed(link.ssh!)) });
    await h.asked;
    expect(h.cancelled).toEqual(['CODE1']);
    expect(h.codes.get('CODE1')).toEqual({ status: 'expired' });
    h.answer(true);
    const body = (await (await response).json()) as { ok: boolean; pairingCode: string };
    expect(body).toMatchObject({ ok: true, result: 'added', pairingCode: 'CODE2' });
    h.codes.set('CODE2', { status: 'used', usedAt: Date.now(), device: 'iPhone' });
    expect(await run).toBe(0);
    expect(h.out.join('\n')).toContain('✓ iPhone 已連上 quasar');
    expect(h.keysFile()).toBe(`restrict,port-forwarding,command="/usr/bin/false",permitlisten="127.0.0.1:1",permitopen="127.0.0.1:4792",permitopen="127.0.0.1:14792" ${PHONE.split(' ').slice(0, 2).join(' ')} hestia-iPhone\n`);
  });

  // docs/plans/connect-flow.md stage 2: said once, carried by every QR code after.
  it('--outside saves the way in from outside: this code and the next carry it first, on its own port', async () => {
    const h = harness();
    const first = connect(['--outside', 'home.example.net:2222'], h.deps);
    const link = await printedLink(h);
    expect(h.out.join('\n')).toContain('已記住從外面連的位址 home.example.net:2222');
    // Two addresses fit a terminal's QR code: the way in from outside is never the one cut.
    expect(link.ssh).toMatchObject({ addresses: ['quasar'], sshPort: 22, addressesWithPort: [{ host: 'home.example.net', port: 2222 }] });
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: null });
    expect(await first).toBe(0);

    h.out.length = 0;
    const second = connect([], h.deps);
    expect((await printedLink(h)).ssh?.addressesWithPort).toEqual([{ host: 'home.example.net', port: 2222 }]);
    h.codes.set('CODE2', { status: 'used', usedAt: Date.now(), device: null });
    expect(await second).toBe(0);
  });

  it('--outside on sshd’s own port goes among the addresses, first; off forgets it', async () => {
    const h = harness();
    const first = connect(['--outside', 'home.example.net'], h.deps);
    const link = await printedLink(h);
    expect(link.ssh).toMatchObject({ addresses: ['home.example.net', 'quasar'], sshPort: 22 });
    expect(link.ssh).not.toHaveProperty('addressesWithPort');
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: null });
    expect(await first).toBe(0);

    h.out.length = 0;
    const second = connect(['--outside', 'off'], h.deps);
    expect((await printedLink(h)).ssh?.addresses).toEqual(['quasar', 'quasar.tail1.ts.net']);
    expect(h.out.join('\n')).toContain('已拿掉從外面連的位址');
    h.codes.set('CODE2', { status: 'used', usedAt: Date.now(), device: null });
    expect(await second).toBe(0);
  });

  it('--outside that isn’t an address: a usage error, nothing saved', async () => {
    const h = harness();
    expect(await connect(['--outside', 'home example'], h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('--outside must be HOST, HOST:PORT or off');
  });

  it('--no-ssh is the URL half alone, and authorized_keys is never touched', async () => {
    const h = harness();
    const run = connect(['--no-ssh'], h.deps);
    const link = await printedLink(h);
    expect(link).toEqual({ url: { backendUrl: 'https://quasar.tail1.ts.net:8443', code: 'CODE1' }, ssh: null });
    expect(h.out.join('\n')).not.toContain('沒有 SSH 備用');
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: null });
    expect(await run).toBe(0);
    expect(h.keysFile()).toBeNull();
  });

  it('--no-url is the SSH half alone: no pairing code until the y, then the phone signs in with a new one', async () => {
    const h = harness();
    const run = connect(['--no-url'], h.deps);
    const link = await printedLink(h);
    expect(link.url).toBeNull();
    expect(link.ssh).not.toBeNull();
    expect(h.codes.size).toBe(0);
    expect(h.out.join('\n')).not.toContain('沒有網址');
    const response = fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: JSON.stringify(signed(link.ssh!)) });
    await h.asked;
    h.answer(true);
    expect(await (await response).json()).toMatchObject({ ok: true, result: 'added', pairingCode: 'CODE1' });
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: 'iPhone' });
    expect(await run).toBe(0);
    expect(h.keysFile()).toContain(`permitopen="127.0.0.1:4792",permitopen="127.0.0.1:14792" ${PHONE.split(' ').slice(0, 2).join(' ')}`);
  });

  it('--no-url with --no-ssh leaves nothing: a usage error under this install’s command', async () => {
    const h = harness();
    expect(await connect(['--no-url', '--no-ssh'], h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('usage: hestia-dev connect');
    expect(h.codes.size).toBe(0);
  });

  it('--public-key adds the pasted key as the restricted line, with no QR code', async () => {
    const h = harness();
    expect(await connect(['--public-key', PHONE], h.deps)).toBe(0);
    expect(h.out.join('\n')).not.toContain('hestia-dev://');
    expect(h.codes.size).toBe(0);
    expect(h.keysFile()).toBe(`restrict,port-forwarding,command="/usr/bin/false",permitlisten="127.0.0.1:1",permitopen="127.0.0.1:4792",permitopen="127.0.0.1:14792" ${PHONE}\n`);
  });

  it('where it can\'t offer SSH, it points at its own --public-key, under this install\'s name', async () => {
    const noTerminal = harness({ interactive: false });
    expect(await connect(['--verbose'], noTerminal.deps)).toBe(0);
    expect(noTerminal.out.join('\n')).toContain('沒有 SSH 備用：這個指令要在終端機裡執行：要在這裡按 y 確認手機的金鑰。沒有終端機時請改用 hestia-dev connect --public-key。');
    const oldSshd = harness({ banner: async () => ({ kind: 'banner', text: 'SSH-2.0-OpenSSH_7.4' }) });
    expect(await connect(['--no-wait'], oldSshd.deps)).toBe(0);
    expect(oldSshd.out.join('\n')).not.toMatch(/hestia(?:-dev)? (?:pair|ssh-authorize)/);
  });

  it('no pairing code after the y: says to run this install\'s connect again, never hestia pair', async () => {
    const h = harness({ issuePairingCode: async () => null });
    const run = connect(['--no-url'], h.deps);
    const link = await printedLink(h);
    const response = fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: JSON.stringify(signed(link.ssh!)) });
    await h.asked;
    h.answer(true);
    await response;
    expect(await run).toBe(0);
    const text = h.out.join('\n');
    expect(text).toContain('或再執行一次 hestia-dev connect。');
    expect(text).not.toMatch(/\bpair\b/);
  });

  it('--public-key takes no other options', async () => {
    const h = harness();
    expect(await connect(['--public-key', PHONE, '--no-ssh'], h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('--public-key takes no other options');
    expect(h.keysFile()).toBeNull();
  });

  it('--no-wait: the URL half alone, saying why there is no SSH fallback (with --verbose), and no waiting', async () => {
    const h = harness();
    expect(await connect(['--no-wait', '--verbose'], h.deps)).toBe(0);
    const text = h.out.join('\n');
    expect(text).toContain('沒有 SSH 備用：--no-wait');
    expect((await printedLink(h)).ssh).toBeNull();
    expect(h.keysFile()).toBeNull();
  });

  it('by default only the QR code, how long it lasts and the link: no ways, nothing about a missing one', async () => {
    const h = harness();
    expect(await connect(['--no-wait'], h.deps)).toBe(0);
    const text = h.out.join('\n');
    expect(text).toContain('3 分鐘內有效');
    expect(text).not.toContain('沒有 SSH 備用');
    expect(text).not.toContain('quasar：');
    const noUrl = harness({ envUrl: undefined, interactive: false });
    await connect([], noUrl.deps);
    expect(noUrl.out.join('\n')).not.toContain('沒有網址：');
  });

  it('with no address for this host, the SSH half alone, and why there is no URL (with --verbose)', async () => {
    const h = harness({ envUrl: undefined });
    const run = connect(['--verbose'], h.deps);
    const link = await printedLink(h);
    expect(link.url).toBeNull();
    expect(link.ssh).not.toBeNull();
    expect(h.out.join('\n')).toContain('沒有網址：');
    const response = fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: JSON.stringify(signed(link.ssh!)) });
    await h.asked;
    h.answer(true);
    await response;
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: 'Pixel' });
    expect(await run).toBe(0);
  });

  it('with neither half, it fails: only this host can use it, the two ways to open one, and both reasons', async () => {
    const h = harness({ envUrl: undefined, banner: async () => ({ kind: 'refused' }) as never });
    expect(await connect([], h.deps)).toBe(1);
    const text = h.out.join('\n');
    expect(text).toContain('其他裝置現在無法連線到這台主機');
    expect(text).toContain('裝 Tailscale（建議）');
    expect(text).toContain('網址：');
    expect(text).toContain('SSH：');
    expect(h.keysFile()).toBeNull();
  });

  it('on a Mac with neither: only this Mac can use it, and where Remote Login is', async () => {
    const h = harness({ envUrl: undefined, remoteLoginSetting: true, banner: async () => ({ kind: 'refused' }) as never });
    expect(await connect([], h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('現在只有這台電腦能用 Hestia');
    expect(h.out.join('\n')).toContain('系統設定 › 一般 › 共享 › 遠端登入');
  });

  // docs/plans/connect-flow.md stage 4: the installer's last step.
  it('--check says which ways in there are, opening nothing', async () => {
    const both = harness();
    expect(await connect(['--check'], both.deps)).toBe(0);
    expect(both.out).toEqual([]);
    const sshOnly = harness({ envUrl: undefined });
    expect(await connect(['--check'], sshOnly.deps)).toBe(0);
    expect(sshOnly.out.join('\n')).toContain('其他裝置會經 SSH 連到這台');
    expect(sshOnly.out.join('\n')).toContain('hestia-dev connect');
    expect(sshOnly.keysFile()).toBeNull();
    const none = harness({ envUrl: undefined, remoteLoginSetting: true, banner: async () => ({ kind: 'refused' }) as never });
    expect(await connect(['--check'], none.deps)).toBe(1);
    expect(none.out.join('\n')).toContain('現在只有這台電腦能用 Hestia');
  });

  it('no address on the tailnet: the QR code is SSH alone, and says how a device away from home gets in', async () => {
    const h = harness({ envUrl: undefined });
    const run = connect([], h.deps);
    const link = await printedLink(h);
    expect(h.out.join('\n')).toContain('在外面要連時，請用 --outside');
    // Ended by a phone turned away, so nothing is left listening.
    void fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: JSON.stringify(signed(link.ssh!)) }).catch(() => {});
    await h.asked;
    h.answer(false);
    expect(await run).toBe(1);
  });

  it('N at the question ends it, and only the one-time line was ever there', async () => {
    const h = harness();
    const run = connect([], h.deps);
    const link = await printedLink(h);
    void fetch(`http://127.0.0.1:${link.ssh!.listenerPort}/`, { method: 'POST', body: JSON.stringify(signed(link.ssh!)) }).catch(() => {});
    await h.asked;
    h.answer(false);
    expect(await run).toBe(1);
    expect(h.keysFile()).toBe('');
  });

  it('time up with no phone: says so, cleans up', async () => {
    const h = harness();
    const run = connect([], h.deps);
    await printedLink(h);
    h.codes.set('CODE1', { status: 'expired' });
    expect(await run).toBe(1);
    expect(h.out.join('\n')).toContain('hestia-dev connect');
    expect(h.keysFile()).toBe('');
  });

  it('r after connecting takes that login back', async () => {
    const revoked: string[] = [];
    const h = harness({ ask: async () => 'r', revokePairing: async (code) => { revoked.push(code); return true; } });
    const run = connect(['--no-ssh'], h.deps);
    await printedLink(h);
    h.codes.set('CODE1', { status: 'used', usedAt: Date.now(), device: null });
    expect(await run).toBe(0);
    expect(revoked).toEqual(['CODE1']);
  });

  it('says so when the terminal is narrower than the QR code', async () => {
    const h = harness({ columns: 30 });
    expect(await connect(['--no-wait'], h.deps)).toBe(0);
    expect(h.out.join('\n')).toContain('終端機太窄');
  });

  it('--help names this install’s command', async () => {
    const h = harness();
    expect(await connect(['--help'], h.deps)).toBe(0);
    expect(h.out.join('\n')).toContain('usage: hestia-dev connect');
  });
});
