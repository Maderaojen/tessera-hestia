import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// tmux keeps the multiplexer's promises, on a real tmux: a server of this
// test's own (its -L name and session prefix set before config.ts is
// read), its shell /bin/sh and no config file, ended when done. The user's
// default server and Hestia's own are only ever listed, never changed.
const SOCKET = vi.hoisted(() => {
  const socket = `hestia-mux-contract-${process.pid}`;
  process.env.HESTIA_TMUX_SOCKET = socket;
  process.env.HESTIA_SESSION_PREFIX = 'hestiact-';
  return socket;
});

import { createTmuxMultiplexer } from '../../src/multiplexer/tmux/index.js';
import { isShellCommand } from '../../src/multiplexer/types.js';
import { multiplexerContract } from './contract.js';
import { endTmuxServer, hasTmux } from '../support/tmux-server.js';

const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCKET, '-f', '/dev/null', ...args], { encoding: 'utf8' });
// Without tmux on PATH the suite shows as skipped.
describe.skipIf(!hasTmux)('tmux', () => {
  const multiplexer = createTmuxMultiplexer();
  beforeAll(() => {
    tmux('new-session', '-d', '-s', 'contract-keep', '/bin/sh');
    tmux('set-option', '-g', 'default-shell', '/bin/sh');
    tmux('set-option', '-s', 'exit-empty', 'off');
    multiplexer.useSessionServers(async () => SOCKET);
  });
  afterAll(() => {
    multiplexer.useSessionServers(async () => null);
    endTmuxServer(SOCKET);
  });
  multiplexerContract('tmux', () => ({ multiplexer, prefix: 'hestiact-', settleMs: 5_000 }));

  // Q-T1063: a screen read over and over (a terminal view's beat) is answered
  // from the last capture while tmux lists no output since; what a program
  // prints later, with nothing sent through tmux, still shows (tmux 3.8).
  it('a screen read over and over still shows what a program prints later', async () => {
    const name = `hestiact-${randomUUID()}`;
    await multiplexer.openSession(name, os.tmpdir());
    try {
      await vi.waitFor(async () => expect(isShellCommand((await multiplexer.foregroundCommand(name)) ?? '')).toBe(true), { timeout: 5_000, interval: 50 });
      await multiplexer.submitText(name, "sleep 2; echo lat''er-marker", 50);
      expect(await multiplexer.readScreen(name, { polled: true })).not.toContain('later-marker');
      await vi.waitFor(async () => expect(await multiplexer.readScreen(name, { polled: true })).toContain('later-marker'), { timeout: 5_000, interval: 100 });
      expect(await multiplexer.screenSize(name)).toMatchObject({ alternate: false });
    } finally {
      await multiplexer.closeSession(name);
    }
  });
});
