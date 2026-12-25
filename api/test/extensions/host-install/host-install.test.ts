import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHostInstall, type HostInstallDeps } from '../../../src/extensions/host-install/service.js';
import { createHostInstallRouter } from '../../../src/extensions/host-install/router.js';
import { findInstallScript } from '../../../src/extensions/host-install/index.js';
import { sendError } from '../../../src/http/errors.js';

const http = { sendError: sendError as never };

let home: string;
let started: { command: string; args: string[]; log: string; env?: NodeJS.ProcessEnv }[];

async function fakeInstall(release: string | null): Promise<HostInstallDeps> {
  const program = path.join(home, '.local', 'share', 'hestia', 'app');
  await mkdir(path.join(program, 'scripts'), { recursive: true });
  await writeFile(path.join(program, 'scripts', 'install.sh'), '#!/usr/bin/env bash\n');
  if (release) await writeFile(path.join(program, '.hestia-release'), `${release}\n`);
  return {
    installScript: path.join(program, 'scripts', 'install.sh'),
    stateDir: path.join(home, '.config', 'madera', 'hestia'),
    version: '0.2.0',
    env: { HESTIA_COMMAND_NAME: 'hestia', HESTIA_NODE_BIN: path.join(home, '.local/share/hestia/node/current/bin/node') },
    home,
    start: (command, args, log, env) => { started.push({ command, args, log, ...(env ? { env } : {}) }); },
    download: async () => { throw new Error('offline'); },
    now: () => Date.now(),
  };
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'hx-host-install-'));
  started = [];
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('host-install', () => {
  it('says what a release install put here, in the home folder\'s short form', async () => {
    const report = createHostInstall(await fakeInstall('v0.2.0')).report();
    expect(report).toEqual({
      v: 1,
      version: '0.2.0',
      release: 'v0.2.0',
      programDir: '~/.local/share/hestia/app',
      dataDir: '~/.config/madera/hestia',
      service: 'hestia-api',
      command: '~/.local/bin/hestia',
      ownNode: '~/.local/share/hestia/node/current/bin/node',
      ownTmux: null,
      removable: true,
      upgradable: true,
    });
  });

  it('names the dev install\'s service from its command', async () => {
    const deps = await fakeInstall('v0.2.0');
    expect(createHostInstall({ ...deps, env: { HESTIA_COMMAND_NAME: 'hestia-dev' } }).report()).toMatchObject({ service: 'hestia-dev-api', command: '~/.local/bin/hestia-dev' });
  });

  it('removes a release install with its own install.sh, detached, and logs into the data folder', async () => {
    const deps = await fakeInstall('v0.2.0');
    expect(createHostInstall(deps).uninstall()).toEqual({ started: true, log: '~/.config/madera/hestia/host-uninstall.log' });
    expect(started).toEqual([{ command: 'bash', args: [deps.installScript, '--uninstall', '--yes'], log: path.join(deps.stateDir, 'host-uninstall.log'), env: deps.env }]);
  });

  it('runs the installer with the environment it was given (the module gives one without the login secrets), never the backend\'s own', async () => {
    const deps = await fakeInstall('v0.2.0');
    const before = process.env.AUTH_PASSWORD_HASH;
    process.env.AUTH_PASSWORD_HASH = 'secret-hash';
    try {
      createHostInstall(deps).uninstall();
    } finally {
      if (before === undefined) delete process.env.AUTH_PASSWORD_HASH; else process.env.AUTH_PASSWORD_HASH = before;
    }
    expect(started[0]?.env).toBe(deps.env);
    expect(started[0]?.env?.AUTH_PASSWORD_HASH).toBeUndefined();
  });

  it('leaves a source checkout alone: not removable from the app', async () => {
    const service = createHostInstall(await fakeInstall(null));
    expect(service.report()).toMatchObject({ release: null, removable: false });
    expect(service.uninstall()).toBeNull();
    expect(started).toEqual([]);
  });

  it('answers 202 once the removal started, 409 when it may not', async () => {
    const app = express().use(createHostInstallRouter(createHostInstall(await fakeInstall('v0.2.0')), http));
    const fixed = express().use(createHostInstallRouter(createHostInstall({ ...(await fakeInstall(null)), installScript: path.join(home, 'nowhere', 'scripts', 'install.sh') }), http));
    for (const [server, status] of [[app, 202], [fixed, 409]] as const) {
      const listening = server.listen(0, '127.0.0.1');
      await new Promise((resolve) => listening.once('listening', resolve));
      try {
        const { port } = listening.address() as AddressInfo;
        expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
        expect((await fetch(`http://127.0.0.1:${port}/uninstall`, { method: 'POST' })).status).toBe(status);
      } finally {
        listening.close();
      }
    }
  });

  it('finds this checkout\'s install.sh', () => {
    expect(findInstallScript()).toBe(path.resolve(import.meta.dirname, '../../../scripts/install.sh'));
  });
});
