import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// 相容測試：tmux 的控制模式（ADR 0111 決策 11），在真的 tmux 上：這個測試
// 自己的 server（-L，名稱與工作階段前綴在 config.ts 讀之前設好），/bin/sh、
// 沒有設定檔，結束時關掉。使用者預設的 server 與 Hestia 自己的都不碰。
// tmux 換版本時重跑（docs/reference/cli-version-alignment.md 的 tmux 一節）。
const SOCKET = vi.hoisted(() => {
  const socket = `hestia-control-compat-${process.pid}`;
  process.env.HESTIA_TMUX_SOCKET = socket;
  process.env.HESTIA_SESSION_PREFIX = 'hestiacc-';
  return socket;
});

import { createTmuxMultiplexer } from '../../src/multiplexer/tmux/index.js';
import { __resetControlForTests, __setControlForTests, controlFor } from '../../src/multiplexer/tmux/control.js';
import { isShellCommand, type ScreenEvent } from '../../src/multiplexer/types.js';
import { endTmuxServer, hasTmux } from '../support/tmux-server.js';

const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCKET, '-f', '/dev/null', ...args], { encoding: 'utf8' });
const WAIT = { timeout: 10_000, interval: 50 };

/** The control clients attached to the session: their pids. */
function controlClients(name: string): number[] {
  try {
    return tmux('list-clients', '-t', name, '-F', '#{client_pid} #{client_control_mode}').split('\n')
      .filter((line) => line.endsWith(' 1')).map((line) => Number(line.split(' ')[0]));
  } catch {
    return [];
  }
}

describe.skipIf(!hasTmux)('tmux control mode on a real tmux', () => {
  const multiplexer = createTmuxMultiplexer();
  let name = '';
  let events: ScreenEvent[] = [];
  let stop: (() => void) | null = null;

  beforeAll(() => {
    tmux('new-session', '-d', '-s', 'control-keep', '/bin/sh');
    tmux('set-option', '-g', 'default-shell', '/bin/sh');
    tmux('set-option', '-s', 'exit-empty', 'off');
    multiplexer.useSessionServers(async () => SOCKET);
  });
  afterAll(() => {
    multiplexer.useSessionServers(async () => null);
    endTmuxServer(SOCKET);
  });
  afterEach(async () => {
    stop?.();
    stop = null;
    __resetControlForTests();
    __setControlForTests();
    await multiplexer.closeSession(name);
  });

  async function watched(): Promise<void> {
    __setControlForTests({ enabled: true });
    name = `hestiacc-${randomUUID()}`;
    await multiplexer.openSession(name, os.tmpdir());
    await vi.waitFor(async () => expect(isShellCommand((await multiplexer.foregroundCommand(name)) ?? '')).toBe(true), WAIT);
    events = [];
    stop = multiplexer.watchScreen!(name, (event) => events.push(event));
    await vi.waitFor(() => expect(events).toContain('watching'), WAIT);
  }

  it('tells of what the pane prints, and the screen read through it shows it', async () => {
    await watched();
    expect(controlClients(name)).toHaveLength(1);
    const before = events.length;
    await multiplexer.submitText(name, "echo con''trol-marker", 50);
    await vi.waitFor(() => expect(events.slice(before)).toContain('changed'), WAIT);
    await vi.waitFor(async () => expect(await multiplexer.readScreen(name, { ansi: true })).toContain('control-marker'), WAIT);
  });

  it('leaves typing from outside working (not read-only, the tmux 3.8 trap) and the window size as it was', async () => {
    await watched();
    const size = tmux('display-message', '-p', '-t', name, '#{window_width}x#{window_height}').trim();
    tmux('send-keys', '-t', name, '-l', "echo out''side-typed");
    tmux('send-keys', '-t', name, 'Enter');
    await vi.waitFor(async () => expect(await multiplexer.readScreen(name)).toContain('outside-typed'), WAIT);
    expect(tmux('display-message', '-p', '-t', name, '#{window_width}x#{window_height}').trim()).toBe(size);
    expect(await multiplexer.screenSize(name)).toMatchObject({ cols: Number(size.split('x')[0]), rows: Number(size.split('x')[1]) });
  });

  it('a pane flooding 300 000 lines: told of it a bounded number of times, and the pane runs to its end', async () => {
    await watched();
    const before = events.length;
    await multiplexer.submitText(name, "seq 1 300000; echo FLOOD''DONE", 50);
    // Read the way a view does: a beat at most.
    await vi.waitFor(async () => expect(await multiplexer.readScreen(name)).toMatch(/^FLOODDONE$/m), { timeout: 60_000, interval: 700 });
    // Without the pause each %output line would be one: thousands.
    expect(events.length - before).toBeLessThan(400);
  }, 90_000); // slow: 300 000 lines through a real pane, about 1 s on quasar, far longer on a loaded host

  it('a killed client is attached again; kill-session ends it', async () => {
    await watched();
    const [pid] = controlClients(name);
    process.kill(pid!, 'SIGKILL');
    await vi.waitFor(() => expect(events).toContain('polling'), WAIT);
    await vi.waitFor(() => expect(events.filter((event) => event === 'watching')).toHaveLength(2), WAIT);
    expect(controlClients(name)).toHaveLength(1);
    const before = events.length;
    tmux('kill-session', '-t', name);
    await vi.waitFor(() => expect(events.slice(before)).toContain('polling'), WAIT);
  });

  it('a tmux older than 3.2 is never attached to: the view polls', async () => {
    __setControlForTests({ enabled: true, version: 'tmux 3.1c' });
    name = `hestiacc-${randomUUID()}`;
    await multiplexer.openSession(name, os.tmpdir());
    expect(await controlFor(name)).toBe(false);
    expect(await multiplexer.readScreen(name)).toBeTypeOf('string');
    expect(controlClients(name)).toEqual([]);
  });
});
