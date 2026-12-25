import http from 'node:http';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/server.js';
import { issueSessionToken } from '../src/auth/index.js';
import { announceRestart } from '../src/streams/mux.js';
import { endEveryStream } from '../src/streams/sse.js';
import { createShutdown, onShutdownSignals, type StoppableServer } from '../src/shutdown/index.js';
import { onLoopback } from './loopback-server.js';

// Stopping on SIGTERM / SIGINT says so first (docs/plans/host-routes.md
// 「主機在更新」): the connected apps are told the host is restarting before
// anything closes, then it stops within SHUTDOWN_GRACE_MS. Nothing here
// signals the test's own process: the shutdown is given its servers, its
// announcement and its exit.

vi.mock('../src/registry/index.js', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(async () => []),
  updateSession: vi.fn(),
  removeSession: vi.fn(),
  reconcile: vi.fn(async () => {}),
}));

function fakeServer(order: string[], name: string, drains = true): StoppableServer & { done?: () => void } {
  const server: StoppableServer & { done?: () => void } = {
    listening: true,
    close(done) { order.push(`${name}.close`); if (drains) done?.(); else server.done = () => done?.(); },
    closeIdleConnections() { order.push(`${name}.idle`); },
    closeAllConnections() { order.push(`${name}.cut`); },
  };
  return server;
}

describe('stopping on SIGTERM or SIGINT: the apps told first (createShutdown)', () => {
  it('tells the apps first, then closes, then goes as the signal would', async () => {
    const order: string[] = [];
    const shutdown = createShutdown({
      announce: () => { order.push('announce'); return 1; },
      endStreams: () => { order.push('streams'); return 1; },
      servers: [fakeServer(order, 'api'), fakeServer(order, 'ssh')],
      exit: (signal) => { order.push(`exit ${signal}`); },
      log: () => {},
    });
    await shutdown('SIGTERM');
    expect(order[0]).toBe('announce');
    expect(order).toEqual(['announce', 'streams', 'api.close', 'api.idle', 'ssh.close', 'ssh.idle', 'exit SIGTERM']);
  });

  it('goes only once what was kept in memory is on record, and goes all the same when that fails', async () => {
    const order: string[] = [];
    const deps = { announce: () => 0, endStreams: () => 0, servers: [], exit: () => { order.push('exit'); }, log: () => {} };
    await createShutdown({ ...deps, handOver: async () => { await Promise.resolve(); order.push('handed over'); } })('SIGTERM');
    expect(order).toEqual(['handed over', 'exit']);
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createShutdown({ ...deps, handOver: async () => { throw new Error('disk full'); } })('SIGTERM');
    expect(order).toEqual(['handed over', 'exit', 'exit']);
    expect(failed).toHaveBeenCalled();
    failed.mockRestore();
  });

  it('goes only once the writes under way are on disk, those of the last requests too', async () => {
    const order: string[] = [];
    let written: () => void = () => {};
    const stopping = createShutdown({
      announce: () => 0,
      endStreams: () => 0,
      servers: [fakeServer(order, 'api')],
      settle: () => { order.push('settling'); return new Promise<void>((resolve) => { written = resolve; }); },
      exit: () => { order.push('exit'); },
      log: () => {},
    })('SIGTERM');
    await vi.waitFor(() => expect(order).toEqual(['api.close', 'api.idle', 'settling']));
    written();
    await stopping;
    expect(order.at(-1)).toBe('exit');
  });

  it('stops the background passes once the apps are told, before anything closes (ADR 0113)', async () => {
    const order: string[] = [];
    const shutdown = createShutdown({
      announce: () => { order.push('announce'); return 0; },
      stopSchedule: () => { order.push('schedule'); },
      endStreams: () => { order.push('streams'); return 0; },
      servers: [fakeServer(order, 'api')],
      exit: (signal) => { order.push(`exit ${signal}`); },
      log: () => {},
    });
    await shutdown('SIGTERM');
    expect(order).toEqual(['announce', 'schedule', 'streams', 'api.close', 'api.idle', 'exit SIGTERM']);
  });

  it('cuts what is still open after the grace, never waiting longer', async () => {
    const order: string[] = [];
    let fire: () => void = () => {};
    const shutdown = createShutdown({
      announce: () => 0,
      endStreams: () => 0,
      servers: [fakeServer(order, 'api', false)],
      exit: (signal) => { order.push(`exit ${signal}`); },
      log: () => {},
      setTimer: (run) => { fire = run; return 1; },
      clearTimer: () => {},
    });
    const stopped = shutdown('SIGINT');
    await Promise.resolve();
    expect(order).not.toContain('exit SIGINT');
    fire();
    await stopped;
    expect(order).toEqual(['api.close', 'api.idle', 'api.cut', 'exit SIGINT']);
  });

  it('goes at once on a second signal', async () => {
    const exits: string[] = [];
    const shutdown = createShutdown({
      announce: () => 0, endStreams: () => 0, servers: [fakeServer([], 'api', false)],
      exit: (signal) => { exits.push(signal); }, log: () => {},
      setTimer: () => 1, clearTimer: () => {},
    });
    void shutdown('SIGTERM');
    await shutdown('SIGTERM');
    expect(exits).toEqual(['SIGTERM']);
  });

  it('still stops when telling the apps throws', async () => {
    const exit = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const shutdown = createShutdown({ announce: () => { throw new Error('boom'); }, endStreams: () => 0, servers: [], exit, log: () => {} });
    await shutdown('SIGTERM');
    expect(exit).toHaveBeenCalledWith('SIGTERM');
    error.mockRestore();
  });

  it('listens for SIGTERM and SIGINT until told to stop', () => {
    const proc = new EventEmitter() as unknown as Pick<NodeJS.Process, 'on' | 'off'>;
    const shutdown = vi.fn(async () => {});
    const stop = onShutdownSignals(shutdown, proc);
    (proc as unknown as EventEmitter).emit('SIGTERM');
    (proc as unknown as EventEmitter).emit('SIGINT');
    expect(shutdown.mock.calls).toEqual([['SIGTERM'], ['SIGINT']]);
    stop();
    (proc as unknown as EventEmitter).emit('SIGTERM');
    expect(shutdown).toHaveBeenCalledTimes(2);
  });
});

describe('a real server stopping', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    if (server?.listening) await new Promise((resolve) => server!.close(resolve));
  });

  it('sends `restarting` on an open stream connection before the stream ends', async () => {
    server = await onLoopback(createApp({}));
    const port = (server.address() as AddressInfo).port;
    const token = issueSessionToken();
    const frames: unknown[] = [];
    let ended: () => void = () => {};
    const whenEnded = new Promise<void>((resolve) => { ended = resolve; });
    let ready: () => void = () => {};
    const whenReady = new Promise<void>((resolve) => { ready = resolve; });
    let buffer = '';
    const req = http.get({ host: '127.0.0.1', port, path: '/api/streams', headers: { Authorization: `Bearer ${token}` } }, (res) => {
      res.setEncoding('utf-8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let at: number;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const data = block.split('\n').find((line) => line.startsWith('data: '));
          if (!data) continue;
          const frame = JSON.parse(data.slice(6)) as { type: string };
          frames.push(frame);
          if (frame.type === 'ready') ready();
        }
      });
      res.on('close', () => ended());
    });
    req.on('error', () => ended());
    await whenReady;

    const exit = vi.fn();
    const lines: string[] = [];
    const shutdown = createShutdown({ announce: announceRestart, endStreams: endEveryStream, servers: [server], exit, log: (line) => lines.push(line) });
    await shutdown('SIGTERM');
    await whenEnded;
    expect(frames.map((frame) => (frame as { type: string }).type)).toEqual(['ready', 'restarting']);
    expect(exit).toHaveBeenCalledWith('SIGTERM');
    expect(server.listening).toBe(false);
    // Nothing left to wait for: the stream ended, so the grace isn't spent.
    expect(lines.at(-1)).toMatch(/every request finished/);
  });
});
