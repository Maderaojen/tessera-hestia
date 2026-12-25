import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import type { ManagedSession } from '../../src/records/types.js';
import { onLoopback } from '../loopback-server.js';

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  submitText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  runCommandLine: vi.fn(async () => {}),
  readScreen: vi.fn(async () => 'pane text'),
  screenSize: vi.fn(async () => ({ cols: 133, rows: 40 })),
  // The view polls (ADR 0111: a multiplexer that can't follow the screen).
  watchScreen: vi.fn(() => null),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

vi.mock('../../src/registry/index.js', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(),
  updateSession: vi.fn(),
  removeSession: vi.fn(),
  reconcile: vi.fn(async () => {}),
}));

const registry = await import('../../src/registry/index.js');
const multiplexer = await import('../../src/multiplexer/index.js');
const paneScroll = await import('../../src/sync/paneScroll.js');

function makeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 'sess-1',
    tmuxName: 'hestia-sess-1',
    cwd: '/some/project',
    projectId: 'proj-1',
    alias: null,
    createdAt: '2026-01-01T00:00:00Z',
    provider: 'claude',
    providerSessionId: 'abc',
    providerSessionFile: null,
    providerLaunchedAt: '2026-01-01T00:00:00Z',
    status: 'ready',
    lastUserMessageAt: null,
    lastUserMessageText: null,
    deliveryUnconfirmedText: null,
    lastError: null,
    pendingInteraction: null,
    turns: [],
    turnsSourceFile: null,
    ...overrides,
  };
}

let auth: string;

beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
});

afterEach(() => {
  vi.clearAllMocks();
  paneScroll.__resetForTests();
});

describe('GET /api/sessions/:id/pane', () => {
  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).get('/api/sessions/nope/pane').set('Authorization', auth);
    expect(res.status).toBe(404);
  });

  it('410s when the session is dead', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1/pane').set('Authorization', auth);
    expect(res.status).toBe(410);
  });

  it('400s on a non-numeric/non-positive lines param', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    const app = createApp();
    const res1 = await request(app).get('/api/sessions/sess-1/pane?lines=abc').set('Authorization', auth);
    expect(res1.status).toBe(400);
    const res2 = await request(app).get('/api/sessions/sess-1/pane?lines=-5').set('Authorization', auth);
    expect(res2.status).toBe(400);
  });

  it('returns pane content, size, and capture metadata on success', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1/pane?lines=100').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ content: 'pane text', cols: 133, rows: 40, ansi: true, history: 100 });
    expect(res.body.capturedAt).toEqual(expect.any(String));
  });

  it('respects ansi=0 to disable ANSI capture', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1/pane?ansi=0').set('Authorization', auth);
    expect(res.body.ansi).toBe(false);
  });

  it('410s when the underlying tmux capture throws (pane gone)', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(multiplexer.readScreen).mockRejectedValueOnce(new Error('no such pane'));
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1/pane').set('Authorization', auth);
    expect(res.status).toBe(410);
  });
});

describe('GET /api/sessions/:id/pane/stream', () => {
  it('404s when the session does not exist (returns a normal JSON response, no SSE)', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).get('/api/sessions/nope/pane/stream').set('Authorization', auth);
    expect(res.status).toBe(404);
  });

  it('410s when the session is dead', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1/pane/stream').set('Authorization', auth);
    expect(res.status).toBe(410);
  });

  // A live SSE connection never ends, so supertest (which waits for the
  // response body to finish) can't be used here without hanging. Instead:
  // start a real ephemeral server, connect with a raw http request, assert
  // on the headers as soon as they arrive, then tear the connection down —
  // no attempt at a full streamed-body assertion (fragile, and not what
  // this endpoint's contract is really about).
  it('opens a text/event-stream with no-cache/keep-alive headers on success', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    const app = createApp();
    const server = await onLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      const headers = await new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
        const req = http.get(
          { host: '127.0.0.1', port, path: '/api/sessions/sess-1/pane/stream', headers: { Authorization: auth } },
          (res) => {
            resolve(res.headers);
            res.destroy();
            req.destroy();
          },
        );
        req.on('error', (err) => {
          // Destroying the socket right after reading headers can itself
          // surface as a benign ECONNRESET on this side — ignore it.
          if (!(err as NodeJS.ErrnoException).code?.includes('ECONNRESET')) reject(err);
        });
      });
      expect(headers['content-type']).toMatch(/^text\/event-stream/);
      expect(headers['cache-control']).toBe('no-cache');
      expect(headers.connection).toBe('keep-alive');
    } finally {
      server.close();
    }
  });
});

describe('GET /api/sessions/:id/pane/stream on a busy host', () => {
  it('says the screen waits to a client that asks (status=1), and only to one that does', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    // The host failed to run tmux once (out of processes); the pane is still there.
    vi.mocked(multiplexer.readScreen).mockRejectedValueOnce(new Error('fork: Resource temporarily unavailable'));
    expect(await firstStreamEvent(createApp(), 'status=1')).toEqual({ status: 'waiting', code: 'pane_capture_failed', ageMs: null });

    vi.mocked(multiplexer.readScreen).mockRejectedValueOnce(new Error('fork: Resource temporarily unavailable'));
    // An older client reads every event as a screen: it hears the next screen, never the status.
    expect(await firstStreamEvent(createApp(), '')).toMatchObject({ content: 'pane text' });
  });
});

// Claude Code 2.1.312's screens (test/fixtures/pane-scroll/claude-code/).
const scrollScreen = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'pane-scroll', 'claude-code', `${name}.2.1.312.txt`), 'utf8');

function claudeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return makeSession({
    activeConversationId: 'conversation-1',
    conversations: [{
      id: 'conversation-1', sequence: 1, kind: 'cli', provider: 'claude', runtimeId: 'claude-code', launchProfile: null, providerSessionId: 'abc',
      startedAt: '2026-01-01T00:00:00Z', endedAt: null, startReason: 'launch', endReason: null,
      transcript: { state: 'pending', file: null, identity: null }, lastUserMessageAt: null, lastUserMessageText: null,
      deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns: [],
    }],
    ...overrides,
  } as Partial<ManagedSession>);
}

async function firstStreamEvent(app: ReturnType<typeof createApp>, query: string): Promise<Record<string, unknown>> {
  const server = await onLoopback(app);
  const { port } = server.address() as AddressInfo;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/api/sessions/sess-1/pane/stream?${query}`, headers: { Authorization: auth } }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => {
        body += chunk.toString();
        const line = body.split('\n').find((entry) => entry.startsWith('data: '));
        if (!line) return;
        resolve(JSON.parse(line.slice(6)) as Record<string, unknown>);
        res.destroy();
        req.destroy();
      });
    });
    req.on('error', (err) => {
      if (!(err as NodeJS.ErrnoException).code?.includes('ECONNRESET')) reject(err);
    });
  }).finally(() => server.close());
}

describe('POST /api/sessions/:id/pane/history', () => {
  beforeEach(() => {
    vi.mocked(multiplexer.screenSize).mockResolvedValue({ cols: 133, rows: 40, alternate: true });
  });

  it("pages Claude's own view back while it sits idle at its input box, and comes back down", async () => {
    vi.mocked(registry.getSession).mockResolvedValue(claudeSession());
    // A conversation that fits on one screen: PageUp changes nothing.
    vi.mocked(multiplexer.readScreen).mockResolvedValue(scrollScreen('bottom.idle'));
    const res = await request(createApp()).post('/api/sessions/sess-1/pane/history').set('Authorization', auth).send({ lines: 300 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lines: 0, complete: true, pages: 0 });
    expect(vi.mocked(multiplexer.sendKey).mock.calls).toEqual([['hestia-sess-1', 'PPage'], ['hestia-sess-1', 'C-End']]);
  });

  it('refuses while a reply or a question is going on, or the screen shows a menu, sending nothing', async () => {
    vi.mocked(multiplexer.readScreen).mockResolvedValue(scrollScreen('bottom.idle'));
    vi.mocked(registry.getSession).mockResolvedValue(claudeSession({ status: 'ready', turnPhase: 'replying' } as Partial<ManagedSession>));
    const replying = await request(createApp()).post('/api/sessions/sess-1/pane/history').set('Authorization', auth).send({ lines: 300 });
    expect(replying.status).toBe(409);
    expect(replying.body).toMatchObject({ code: 'pane_history_unavailable', params: { reason: 'busy' } });

    vi.mocked(registry.getSession).mockResolvedValue(claudeSession());
    vi.mocked(multiplexer.readScreen).mockResolvedValue(scrollScreen('menu.model'));
    const menu = await request(createApp()).post('/api/sessions/sess-1/pane/history').set('Authorization', auth).send({ lines: 300 });
    expect(menu.body).toMatchObject({ code: 'pane_history_unavailable', params: { reason: 'busy' } });
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('400s on a bad line count, 409s with no CLI running', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(claudeSession());
    for (const lines of [0, 2001, 'all']) {
      const bad = await request(createApp()).post('/api/sessions/sess-1/pane/history').set('Authorization', auth).send({ lines });
      expect(bad.status).toBe(400);
    }
    vi.mocked(registry.getSession).mockResolvedValue(claudeSession({ status: 'dead' }));
    const dead = await request(createApp()).post('/api/sessions/sess-1/pane/history').set('Authorization', auth).send({ lines: 300 });
    expect(dead.status).toBe(409);
    expect(dead.body.code).toBe('no_running_cli');
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('the stream says how much of the content is history and whether more can be collected now', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(claudeSession());
    vi.mocked(multiplexer.readScreen).mockResolvedValue(scrollScreen('bottom.idle'));
    const first = await firstStreamEvent(createApp(), 'ansi=1&lines=300');
    expect(first).toMatchObject({ alternate: true, content: scrollScreen('bottom.idle'), cliHistory: { lines: 0, complete: false, ready: true, lost: false } });
  });

  it('a pane not in a full-screen view, or another CLI, streams as before', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(claudeSession());
    vi.mocked(multiplexer.screenSize).mockResolvedValue({ cols: 133, rows: 40, alternate: false });
    vi.mocked(multiplexer.readScreen).mockResolvedValue('$ ls');
    const first = await firstStreamEvent(createApp(), 'ansi=1');
    expect(first).toMatchObject({ content: '$ ls', alternate: false });
    expect(first).not.toHaveProperty('cliHistory');
  });
});
