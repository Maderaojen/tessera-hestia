import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parsePublicKey, restrictedLine } from '../../src/ssh-access/authorizedKeys.js';
import { openSshVersion, readSshdBanner, supportsPermitListen } from '../../src/ssh-access/sshdInfo.js';

// The lines Hestia writes, against a real sshd: this machine's own
// /usr/sbin/sshd, run as this user on a free 127.0.0.1 port with its own
// host key and authorized_keys in a temporary directory (never ~/.ssh, never
// the system's sshd). Skipped where there is no sshd or it won't start
// unprivileged (Linux without /run/sshd, say).

const SSHD = '/usr/sbin/sshd';
const available = existsSync(SSHD) && (() => {
  try {
    execFileSync('ssh', ['-V'], { stdio: 'ignore' });
    execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' });
  } catch (error) {
    // ssh-keygen -? exits 1 after printing its usage: there.
    if ((error as { status?: number }).status === undefined) return false;
  }
  return true;
})();

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Resolves when something accepts a connection on 127.0.0.1:port; rejects after `ms`. */
function untilListening(port: number, ms = 5000): Promise<void> {
  return vi.waitFor(async () => {
    const up = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (!up) throw new Error(`nothing on ${port}`);
  }, { timeout: ms, interval: 50 });
}

/** The child's exit code once it has exited (null: ended by a signal). */
const exited = (child: ChildProcess) => new Promise<number | null>((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode);
  else child.once('exit', (code) => resolve(code));
});

describe.skipIf(!available)('Hestia’s authorized_keys line against a real sshd', () => {
  let dir = '';
  let sshPort = 0;
  let sshd: ChildProcess | null = null;
  let started = false;
  let banner = '';
  const children: ChildProcess[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'hestia-sshd-'));
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, 'hostkey')]);
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, 'client')]);
    writeFileSync(path.join(dir, 'authorized_keys'), '', { mode: 0o600 });
    sshPort = await freePort();
    writeFileSync(path.join(dir, 'sshd_config'), [
      `Port ${sshPort}`, 'ListenAddress 127.0.0.1', `HostKey ${path.join(dir, 'hostkey')}`,
      `AuthorizedKeysFile ${path.join(dir, 'authorized_keys')}`, 'PasswordAuthentication no',
      'KbdInteractiveAuthentication no', 'UsePAM no', 'StrictModes no', `PidFile ${path.join(dir, 'sshd.pid')}`, '',
    ].join('\n'));
    sshd = spawn(SSHD, ['-D', '-e', '-f', path.join(dir, 'sshd_config')], { stdio: 'ignore' });
    try {
      await untilListening(sshPort);
      const answer = await readSshdBanner(sshPort);
      if (answer.kind === 'banner') banner = answer.text;
      started = true;
    } catch {
      started = false;
    }
  });

  afterAll(() => {
    for (const child of children) child.kill();
    sshd?.kill();
  });

  /** ssh -N with this forward, for the key on the line Hestia writes (for `ports`, 4791 unless said). */
  function forward(flag: '-L' | '-R', spec: string, noListen: boolean, ports: number[] = [4791]): ChildProcess {
    const pub = readFileSync(path.join(dir, 'client.pub'), 'utf8');
    writeFileSync(path.join(dir, 'authorized_keys'), `${restrictedLine(parsePublicKey(pub)!, ports, 'test', { noListen })}\n`);
    const child = spawn('ssh', [
      '-F', '/dev/null', '-i', path.join(dir, 'client'), '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
      '-o', 'UserKnownHostsFile=/dev/null', '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR',
      '-o', 'ExitOnForwardFailure=yes', '-p', String(sshPort), '-N', flag, spec, `${os.userInfo().username}@127.0.0.1`,
    ], { stdio: 'ignore' });
    children.push(child);
    return child;
  }

  it('lets a key on the old line listen on this computer’s loopback (the hole), and not on the new one', async (ctx) => {
    if (!started) return ctx.skip();
    const version = openSshVersion(banner);
    if (!supportsPermitListen({ kind: 'banner', text: banner })) return ctx.skip();
    expect(version).not.toBeNull();

    const squat = await freePort();
    const old = forward('-R', `127.0.0.1:${squat}:127.0.0.1:${sshPort}`, false);
    await untilListening(squat);
    old.kill();
    await exited(old);

    const blocked = await freePort();
    const now = forward('-R', `127.0.0.1:${blocked}:127.0.0.1:${sshPort}`, true);
    // Refused by sshd: ExitOnForwardFailure ends ssh with an error.
    const code = await exited(now);
    expect(code).not.toBeNull();
    expect(code).not.toBe(0);
  }, 30_000); // slow: starts a real sshd

  it('still lets the new line forward to the Hestia port it names (accepted by sshd at all)', async (ctx) => {
    if (!started || !supportsPermitListen({ kind: 'banner', text: banner })) return ctx.skip();
    // Something on 127.0.0.1:4791 isn't needed: the forward's own listener comes up only once sshd accepted the key.
    const local = await freePort();
    const child = forward('-L', `127.0.0.1:${local}:127.0.0.1:4791`, true);
    await untilListening(local);
    expect(child.exitCode).toBeNull();
    child.kill();
  }, 30_000); // slow: starts a real sshd

  // docs/specs/ssh-servers.md §3.3 經 SSH 轉送的請求: through sshd, a request
  // on the SSH listener is 'ssh', and a line narrowed to it forwards nowhere else.
  it('a moved line reaches the SSH listener, where the request is ssh; the API’s own port is refused', async (ctx) => {
    if (!started) return ctx.skip();
    const express = (await import('express')).default;
    const { markSshForwardServer } = await import('../../src/ssh-forward/listener.js');
    const { reachedBy } = await import('../../src/remote-control/access.js');
    const app = express();
    app.get('/way', (req, res) => { res.json(reachedBy(req)); });
    const listen = (ssh: boolean) => new Promise<http.Server>((resolve) => {
      const made = http.createServer(app);
      if (ssh) markSshForwardServer(made);
      const listening = made.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const api = await listen(false);
    const listener = await listen(true);
    const portOf = (server: http.Server) => (server.address() as net.AddressInfo).port;
    const get = (port: number) => new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/way', agent: false }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve(JSON.parse(body) as string));
      }).on('error', reject);
    });
    try {
      const noListen = supportsPermitListen({ kind: 'banner', text: banner });
      const toListener = await freePort();
      const toApi = await freePort();
      const child = forward('-L', `127.0.0.1:${toListener}:127.0.0.1:${portOf(listener)}`, noListen, [portOf(listener)]);
      await untilListening(toListener);
      expect(await get(toListener)).toBe('ssh');
      child.kill();
      await exited(child);
      const refused = forward('-L', `127.0.0.1:${toApi}:127.0.0.1:${portOf(api)}`, noListen, [portOf(listener)]);
      await untilListening(toApi);
      // sshd refuses the channel (permitopen): the connection closes with no answer.
      await expect(get(toApi)).rejects.toThrow();
      refused.kill();
      // Straight to the API's port, from this computer: still this computer.
      expect(await get(portOf(api))).toBe('thisComputer');
    } finally {
      api.close();
      listener.close();
    }
  }, 30_000); // slow: starts a real sshd
});
