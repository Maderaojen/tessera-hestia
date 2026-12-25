import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareReleaseVersions } from '../../../src/contract/hostInstall.js';
import { createHostInstall, UPGRADE_LIMIT_MS, type HostInstallDeps } from '../../../src/extensions/host-install/service.js';
import { createHostInstallRouter } from '../../../src/extensions/host-install/router.js';
import { sendError } from '../../../src/http/errors.js';

// Upgrading this host's Hestia when the app is newer:
// only ever up, the installer checked against the saved release key and
// SHA256SUMS before it runs, outside the backend, and its state read back.
const http = { sendError: sendError as never };
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });

let home: string;
let started: { command: string; args: string[]; log: string; env?: NodeJS.ProcessEnv }[];
let downloads: string[];
let now: number;

function release(installer: string, options: { signWith?: typeof keys; sums?: string } = {}): Record<string, Buffer> {
  const sums = Buffer.from(options.sums ?? `${createHash('sha256').update(installer).digest('hex')}  install.sh\n0000  hestia-v0.3.0.tar.gz\n`);
  return { 'install.sh': Buffer.from(installer), SHA256SUMS: sums, 'SHA256SUMS.sig': sign('sha256', sums, (options.signWith ?? keys).privateKey) };
}

async function fakeInstall(installed: string | null, files: Record<string, Buffer> | null, saveKey = true): Promise<HostInstallDeps> {
  const hestiaHome = path.join(home, '.local', 'share', 'hestia');
  const program = path.join(hestiaHome, 'app');
  await mkdir(path.join(program, 'scripts'), { recursive: true });
  await writeFile(path.join(program, 'scripts', 'install.sh'), '#!/usr/bin/env bash\n');
  if (installed) await writeFile(path.join(program, '.hestia-release'), `${installed}\n`);
  if (saveKey) await writeFile(path.join(hestiaHome, 'release-public.pem'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  return {
    installScript: path.join(program, 'scripts', 'install.sh'),
    stateDir: path.join(home, '.config', 'madera', 'hestia'),
    version: (installed ?? '0.2.0').replace(/^v/, ''),
    env: { HESTIA_COMMAND_NAME: 'hestia', HESTIA_VERSION: 'v0.1.0', HESTIA_UPGRADE_BASE: 'https://releases.example/latest/download/' },
    home,
    start: (command, args, log, env) => { started.push({ command, args, log, env }); },
    download: async (url) => {
      downloads.push(url);
      const file = files?.[url.slice(url.lastIndexOf('/') + 1)];
      if (!file) throw new Error('404');
      return file;
    },
    now: () => now,
  };
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'hx-host-upgrade-'));
  started = [];
  downloads = [];
  now = 1_000_000;
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('release versions', () => {
  it('orders releases and betas, with or without the v', () => {
    expect(compareReleaseVersions('v0.2.0', '0.1.9')).toBe(1);
    expect(compareReleaseVersions('0.1.9', 'v0.2.0')).toBe(-1);
    expect(compareReleaseVersions('v1.10.0', 'v1.9.3')).toBe(1);
    expect(compareReleaseVersions('v0.2.0-beta.2', 'v0.2.0')).toBe(-1);
    expect(compareReleaseVersions('v0.2.0-beta.2', 'v0.2.0-beta.1')).toBe(1);
    expect(compareReleaseVersions('v0.2.0', '0.2.0')).toBe(0);
    expect(compareReleaseVersions('main', '0.2.0')).toBeNull();
  });
});

describe('upgrading this host', () => {
  it('only ever goes up: an app the same or older changes nothing, downloads nothing', async () => {
    const service = createHostInstall(await fakeInstall('v0.3.0', release('echo hi')));
    for (const app of ['0.3.0', 'v0.2.9', '0.3.0-beta.4']) expect(await service.upgrade(app)).toEqual({ started: false, reason: 'current' });
    expect(downloads).toEqual([]);
    expect(started).toEqual([]);
    expect(service.upgradeStatus()).toMatchObject({ state: 'idle' });
  });

  it('runs the checked installer outside the backend, with nothing that would pin an older version', async () => {
    const deps = await fakeInstall('v0.2.0', release('echo upgraded'));
    const service = createHostInstall(deps);
    expect(await service.upgrade('0.3.0')).toEqual({ started: true, from: 'v0.2.0' });
    expect(downloads).toEqual(['install.sh', 'SHA256SUMS', 'SHA256SUMS.sig'].map((name) => `https://releases.example/latest/download/${name}`));
    expect(started).toHaveLength(1);
    const [run] = started;
    expect(run!.command).toBe('sh');
    expect(run!.env).not.toHaveProperty('HESTIA_VERSION');
    expect(run!.env).toMatchObject({ HESTIA_HOME: path.join(home, '.local', 'share', 'hestia') });
    expect(readFileSync(run!.args[3]!, 'utf8')).toBe('echo upgraded');
    expect(service.upgradeStatus()).toMatchObject({ state: 'running', from: 'v0.2.0', startedAt: now });
    // One at a time.
    expect(await service.upgrade('0.3.0')).toEqual({ started: false, reason: 'running' });
  });

  it('reads how it went from the shell it starts: done, or failed with its last line', async () => {
    for (const [installer, state, exitCode, lastLine] of [['echo "\u001b[32m✓ Hestia v0.3.0\u001b[0m"', 'done', 0, '✓ Hestia v0.3.0'], ['echo nope; exit 4', 'failed', 4, 'nope']] as const) {
      await rm(path.join(home, '.config'), { recursive: true, force: true });
      started = [];
      const deps = await fakeInstall('v0.2.0', release(installer));
      const service = createHostInstall({ ...deps, start: (command, args, log, env) => { spawnSync(command, args, { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'ignore', 'ignore'] }); spawnSync('sh', ['-c', 'sh "$1" >>"$2" 2>&1 </dev/null', 'x', args[3]!, log]); } });
      expect(await service.upgrade('v0.3.0')).toMatchObject({ started: true });
      expect(service.upgradeStatus()).toMatchObject({ state, exitCode, lastLine });
    }
  });

  it('takes one that never ends as failed', async () => {
    const service = createHostInstall(await fakeInstall('v0.2.0', release('sleep 1')));
    await service.upgrade('0.3.0');
    now += UPGRADE_LIMIT_MS + 1;
    expect(service.upgradeStatus()).toMatchObject({ state: 'failed', exitCode: null });
  });

  it('runs nothing when the signature, the checksum or the download is wrong, or there is no saved key', async () => {
    const cases: [Record<string, Buffer> | null, boolean, string][] = [
      [release('echo x', { signWith: other }), true, 'signature'],
      [release('echo x', { sums: `${'0'.repeat(64)}  install.sh\n` }), true, 'checksum'],
      [null, true, 'download'],
      [release('echo x'), false, 'no_key'],
    ];
    for (const [files, saveKey, reason] of cases) {
      await rm(path.join(home, '.local'), { recursive: true, force: true });
      const service = createHostInstall(await fakeInstall('v0.2.0', files, saveKey));
      expect(await service.upgrade('0.3.0'), reason).toEqual({ started: false, reason });
      expect(service.upgradeStatus().state).toBe('idle');
    }
    expect(started).toEqual([]);
  });

  it('runs no installer from an older release’s signed files (a replay): the signed SHA256SUMS names its release', async () => {
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const cases: [string, string][] = [
      // An older release, or this one again, correctly signed: not newer.
      [`${hash('echo old')}  install.sh\n0000  hestia-v0.1.0.tar.gz\n`, 'current'],
      [`${hash('echo old')}  install.sh\n0000  hestia-v0.2.0.tar.gz\n`, 'current'],
      // No release named, or two.
      [`${hash('echo old')}  install.sh\n`, 'checksum'],
      [`${hash('echo old')}  install.sh\n0000  hestia-v0.3.0.tar.gz\n0000  hestia-v0.4.0.tar.gz\n`, 'checksum'],
    ];
    for (const [sums, reason] of cases) {
      await rm(path.join(home, '.local'), { recursive: true, force: true });
      const service = createHostInstall(await fakeInstall('v0.2.0', release('echo old', { sums })));
      expect(await service.upgrade('0.3.0'), sums).toEqual({ started: false, reason });
    }
    expect(started).toEqual([]);
    // The *name form sha256sum -b writes is read too.
    await rm(path.join(home, '.local'), { recursive: true, force: true });
    const binary = createHostInstall(await fakeInstall('v0.2.0', release('echo new', { sums: `${hash('echo new')} *install.sh\n0000 *hestia-v0.3.0.tar.gz\n` })));
    expect(await binary.upgrade('0.3.0')).toEqual({ started: true, from: 'v0.2.0' });
  });

  it('answers over HTTP: 202 started, 200 why not, 400 without a version, 409 for a source checkout', async () => {
    const servers = [
      [express().use(express.json()).use(createHostInstallRouter(createHostInstall(await fakeInstall('v0.2.0', release('echo x'))), http)), [['0.3.0', 202], ['0.2.0', 200], ['latest', 400]]],
    ] as const;
    for (const [server, cases] of servers) {
      const listening = server.listen(0, '127.0.0.1');
      await new Promise((resolve) => listening.once('listening', resolve));
      try {
        const { port } = listening.address() as AddressInfo;
        for (const [atLeast, status] of cases) {
          const response = await fetch(`http://127.0.0.1:${port}/upgrade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ atLeast }) });
          expect(response.status, atLeast).toBe(status);
        }
        expect(await (await fetch(`http://127.0.0.1:${port}/upgrade`)).json()).toMatchObject({ v: 1, state: 'running' });
      } finally {
        listening.close();
      }
    }
    await rm(path.join(home, '.local'), { recursive: true, force: true });
    await rm(path.join(home, '.config'), { recursive: true, force: true });
    const source = express().use(express.json()).use(createHostInstallRouter(createHostInstall(await fakeInstall(null, release('echo x'))), http));
    const listening = source.listen(0, '127.0.0.1');
    await new Promise((resolve) => listening.once('listening', resolve));
    try {
      const { port } = listening.address() as AddressInfo;
      expect((await fetch(`http://127.0.0.1:${port}/upgrade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"atLeast":"0.3.0"}' })).status).toBe(409);
      expect(existsSync(path.join(home, '.config', 'madera', 'hestia', 'host-upgrade'))).toBe(false);
    } finally {
      listening.close();
    }
  });
});
