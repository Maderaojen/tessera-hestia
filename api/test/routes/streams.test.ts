import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Router } from 'express';
import { createApp } from '../../src/server.js';
import { issueSessionToken, revokeToken } from '../../src/auth/index.js';
import { publish } from '../../src/streams/session-stream.js';
import { __openStreamsForTests, matchLiveStream } from '../../src/streams/mux.js';
import type { StreamMuxControl } from '../../src/contract/streams.js';
import type { ManagedSession } from '../../src/records/types.js';
import type { StreamSink } from '../../src/streams/types.js';
import { onLoopback } from '../loopback-server.js';

// GET /streams: every live stream of a client on one connection
// (capability stream_mux, contract/streams.ts).

vi.mock('../../src/registry/index.js', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(),
  updateSession: vi.fn(),
  removeSession: vi.fn(),
  reconcile: vi.fn(async () => {}),
}));
vi.mock('../../src/sync/draftLaunch.js', () => ({ discardedDraft: vi.fn(() => null) }));

const registry = await import('../../src/registry/index.js');

function makeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 'sess-1', tmuxName: 'hestia-sess-1', cwd: '/some/project', projectId: 'proj-1', alias: null,
    createdAt: '2026-01-01T00:00:00Z', provider: 'claude', providerSessionId: 'abc', providerSessionFile: null,
    providerLaunchedAt: '2026-01-01T00:00:00Z', status: 'ready', lastUserMessageAt: null, lastUserMessageText: null,
    deliveryUnconfirmedText: null, lastError: null, pendingInteraction: null, turns: [], turnsSourceFile: null,
    ...overrides,
  };
}

type Frame = { event: string | null; data: unknown };

// A raw SSE reader on a real server: the frames so far, and a wait for one.
function openMux(port: number, auth: string, path = '/api/streams') {
  const frames: Frame[] = [];
  const waiters: { test: (frame: Frame) => boolean; resolve: (frame: Frame) => void }[] = [];
  let ended = false;
  let endedResolve: () => void = () => {};
  const endedPromise = new Promise<void>((resolve) => { endedResolve = resolve; });
  let buffer = '';
  let status = 0;
  const req = http.get({ host: '127.0.0.1', port, path, headers: { Authorization: auth } }, (res) => {
    status = res.statusCode ?? 0;
    res.setEncoding('utf-8');
    res.on('data', (chunk: string) => {
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        let event: string | null = null;
        let data: string | null = null;
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7);
          else if (line.startsWith('data: ')) data = line.slice(6);
        }
        if (data === null) continue;
        const frame = { event, data: JSON.parse(data) as unknown };
        frames.push(frame);
        for (const waiter of [...waiters]) {
          if (waiter.test(frame)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(frame);
          }
        }
      }
    });
    res.on('close', () => { ended = true; endedResolve(); });
  });
  req.on('error', () => { ended = true; endedResolve(); });
  return {
    frames,
    get status() { return status; },
    get ended() { return ended; },
    whenEnded: endedPromise,
    next(test: (frame: Frame) => boolean): Promise<Frame> {
      const seen = frames.find(test);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve) => waiters.push({ test, resolve }));
    },
    close() { req.destroy(); },
  };
}

const named = (stream: string) => (frame: Frame) => frame.event === `stream:${stream}`;

async function waitFor(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 2_000, interval: 10 });
}

let token: string;
let auth: string;
let server: http.Server;
let port: number;
let app: ReturnType<typeof createApp>;

async function startServer(options: Parameters<typeof createApp>[0] = {}): Promise<void> {
  app = createApp(options);
  server = await onLoopback(app);
  port = (server.address() as AddressInfo).port;
}

beforeEach(() => {
  token = issueSessionToken();
  auth = `Bearer ${token}`;
  vi.mocked(registry.getSession).mockImplementation(async (id: string) => (id === 'sess-1' ? makeSession() : id === 'dead' ? makeSession({ id: 'dead', status: 'dead' }) : undefined));
  vi.mocked(registry.listSessions).mockResolvedValue([makeSession()]);
});

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  vi.clearAllMocks();
});

async function ready(mux: ReturnType<typeof openMux>): Promise<string> {
  const frame = await mux.next((f) => f.event === null && (f.data as StreamMuxControl).type === 'ready');
  return (frame.data as Extract<StreamMuxControl, { type: 'ready' }>).connection;
}

function subscribe(connection: string, stream: string, path: string, as = auth) {
  return request(app).post(`/api/streams/${connection}`).set('Authorization', as).send({ stream, path });
}

describe('GET /api/streams', () => {
  it('is listed in GET /meta', async () => {
    await startServer();
    const res = await request(app).get('/api/meta').set('Authorization', auth);
    expect(res.body.capabilities).toContain('stream_mux');
  });

  it('carries two streams on one connection, each under its own name', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    expect((await subscribe(connection, 'one', '/sessions/sess-1/events?shape=v1')).status).toBe(204);
    expect((await subscribe(connection, 'list', '/sessions/events')).status).toBe(204);
    expect((await mux.next(named('one'))).data).toMatchObject({ type: 'update', session: { id: 'sess-1' } });
    expect((await mux.next(named('list'))).data).toMatchObject({ type: 'snapshot', sessions: [{ id: 'sess-1' }] });

    publish('sess-1', { type: 'update', session: makeSession({ alias: 'renamed' }) });
    await waitFor(() => mux.frames.filter(named('one')).length === 2 && mux.frames.filter(named('list')).length === 2);
    expect(mux.frames.filter(named('one'))[1]!.data).toMatchObject({ type: 'update', session: { alias: 'renamed' } });
    expect(mux.frames.filter(named('list'))[1]!.data).toMatchObject({ type: 'update', session: { alias: 'renamed' } });
    mux.close();
  });

  it('carries more streams than a browser keeps connections to one host', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    for (let i = 0; i < 10; i++) expect((await subscribe(connection, `s${i}`, '/sessions/sess-1/events')).status).toBe(204);
    await waitFor(() => Array.from({ length: 10 }, (_, i) => mux.frames.some(named(`s${i}`))).every(Boolean));
    expect(__openStreamsForTests().streams).toBe(10);
    mux.close();
  });

  it('stops a stream once it is removed, and leaves the others', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    await subscribe(connection, 'a', '/sessions/sess-1/events');
    await subscribe(connection, 'b', '/sessions/sess-1/events');
    await waitFor(() => mux.frames.some(named('a')) && mux.frames.some(named('b')));
    expect((await request(app).delete(`/api/streams/${connection}/a`).set('Authorization', auth)).status).toBe(204);
    publish('sess-1', { type: 'update', session: makeSession({ alias: 'later' }) });
    await waitFor(() => mux.frames.filter(named('b')).length === 2);
    expect(mux.frames.filter(named('a'))).toHaveLength(1);
    // Removing it again is no error.
    expect((await request(app).delete(`/api/streams/${connection}/a`).set('Authorization', auth)).status).toBe(204);
    mux.close();
  });

  it('drops every stream when the connection closes', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    await subscribe(connection, 'a', '/sessions/sess-1/events');
    await subscribe(connection, 'b', '/sessions/events');
    expect(__openStreamsForTests()).toEqual({ connections: 1, streams: 2 });
    mux.close();
    await waitFor(() => __openStreamsForTests().connections === 0);
    expect(__openStreamsForTests().streams).toBe(0);
    expect((await subscribe(connection, 'c', '/sessions/events')).status).toBe(404);
  });

  it('ends a stream its own GET would end (a deleted session)', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    await subscribe(connection, 'a', '/sessions/sess-1/events');
    await mux.next(named('a'));
    publish('sess-1', { type: 'deleted' });
    expect((await mux.next((f) => f.event === null && (f.data as StreamMuxControl).type === 'end')).data).toEqual({ type: 'end', stream: 'a' });
    expect(mux.frames.filter(named('a')).at(-1)!.data).toEqual({ type: 'deleted' });
    expect(__openStreamsForTests().streams).toBe(0);
    mux.close();
  });

  it('refuses a stream as its own GET would', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    const missing = await subscribe(connection, 'a', '/sessions/nope/events');
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('not_found');
    expect((await request(app).get('/api/sessions/nope/events').set('Authorization', auth)).status).toBe(404);
    expect((await subscribe(connection, 'b', '/sessions/dead/pane/stream')).body.code).toBe('session_dead');
    expect((await subscribe(connection, 'c', '/sessions/sess-1/pane/stream?lines=-1')).status).toBe(400);
    expect((await subscribe(connection, 'd', '/sessions/sess-1')).status).toBe(404);
    expect((await subscribe(connection, 'bad id', '/sessions/events')).status).toBe(400);
    expect(__openStreamsForTests().streams).toBe(0);
    mux.close();
  });

  it('takes streams only from the login that opened it', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    expect((await request(app).post(`/api/streams/${connection}`).send({ stream: 'a', path: '/sessions/events' })).status).toBe(401);
    const other = `Bearer ${issueSessionToken()}`;
    expect((await subscribe(connection, 'a', '/sessions/events', other)).status).toBe(404);
    expect((await request(app).delete(`/api/streams/${connection}/a`).set('Authorization', other)).status).toBe(204);
    expect(__openStreamsForTests().streams).toBe(0);
    mux.close();
  });

  it('is opened with a stream ticket, once, or not at all', async () => {
    await startServer();
    expect((await request(app).get('/api/streams')).status).toBe(401);
    const { body } = await request(app).post('/api/auth/stream-ticket').set('Authorization', auth);
    const mux = openMux(port, '', `/api/streams?ticket=${body.ticket as string}`);
    await ready(mux);
    expect((await request(app).get(`/api/streams?ticket=${body.ticket as string}`)).status).toBe(401);
    mux.close();
  });

  it('ends with its login, and every stream on it', async () => {
    await startServer();
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    await subscribe(connection, 'a', '/sessions/sess-1/events');
    revokeToken(token);
    await mux.whenEnded;
    await waitFor(() => __openStreamsForTests().connections === 0);
    expect(__openStreamsForTests().streams).toBe(0);
  });

  it('carries an optional module\'s live stream, which its own GET serves too', async () => {
    const sinks: StreamSink[] = [];
    const closed = vi.fn();
    const produce = (_req: unknown, open: () => StreamSink) => {
      const sink = open();
      sinks.push(sink);
      sink.onClose(closed);
      sink.send({ hello: true });
    };
    await startServer({ modules: [{ id: 'example', capabilities: [], routes: [{ path: '/example', router: Router(), liveStreams: { '/events': produce } }] }] });
    const mux = openMux(port, auth);
    const connection = await ready(mux);
    expect((await subscribe(connection, 'm', '/example/events')).status).toBe(204);
    expect((await mux.next(named('m'))).data).toEqual({ hello: true });
    const own = openMux(port, auth, '/api/example/events');
    expect((await own.next(() => true)).data).toEqual({ hello: true });
    own.close();
    mux.close();
    await waitFor(() => closed.mock.calls.length === 2);
  });
});

describe('matchLiveStream', () => {
  const produce = () => {};
  const streams = [
    { path: '/sessions/events', produce },
    { path: '/sessions/:id/events', produce },
  ];
  it('takes a literal path before a parameter, and decodes parameters', () => {
    expect(matchLiveStream(streams, '/sessions/events')?.params).toEqual({});
    expect(matchLiveStream(streams, '/sessions/a%20b/events')?.params).toEqual({ id: 'a b' });
    expect(matchLiveStream(streams, '/sessions//events')).toBeNull();
    expect(matchLiveStream(streams, '/sessions/a/events/x')).toBeNull();
  });
});
