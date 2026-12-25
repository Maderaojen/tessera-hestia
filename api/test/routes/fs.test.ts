import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createServer } from 'node:http';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import { FsBrowserError } from '../../src/files/fs-browser.js';

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

vi.mock('../../src/files/fs-browser.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/files/fs-browser.js')>();
  return { ...actual, listDirectory: vi.fn(), searchDirectories: vi.fn() };
});

vi.mock('../../src/files/folder-marks.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/files/folder-marks.js')>();
  const marker = { marks: vi.fn(async () => new Map()), info: vi.fn() };
  return { ...actual, folderMarker: () => marker };
});

vi.mock('../../src/files/folder-shortcuts.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/files/folder-shortcuts.js')>();
  const service = { shortcuts: vi.fn(async () => ({ pins: [], frequent: [] })), pin: vi.fn(), unpin: vi.fn() };
  return { ...actual, folderShortcuts: () => service };
});

const fsBrowser = await import('../../src/files/fs-browser.js');
const { folderShortcuts, PinsFull, NotAFolder } = await import('../../src/files/folder-shortcuts.js');
const { folderMarker } = await import('../../src/files/folder-marks.js');

let auth: string;

beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/fs', () => {
  it('requires auth', async () => {
    const app = createApp();
    const res = await request(app).get('/api/fs');
    expect(res.status).toBe(401);
  });

  it('passes an empty path through when no ?path= is given', async () => {
    vi.mocked(fsBrowser.listDirectory).mockResolvedValueOnce({ path: '/home/dev', parent: '/home', entries: [] });
    const app = createApp();
    const res = await request(app).get('/api/fs').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(fsBrowser.listDirectory).toHaveBeenCalledWith('');
    expect(res.body).toEqual({ path: '/home/dev', parent: '/home', entries: [] });
  });

  it('passes the ?path= query through', async () => {
    vi.mocked(fsBrowser.listDirectory).mockResolvedValueOnce({ path: '/tmp', parent: '/', entries: [] });
    const app = createApp();
    const res = await request(app).get('/api/fs?path=/tmp').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(fsBrowser.listDirectory).toHaveBeenCalledWith('/tmp');
  });

  it('maps NOT_FOUND to 404', async () => {
    vi.mocked(fsBrowser.listDirectory).mockRejectedValueOnce(new FsBrowserError('nope', 'NOT_FOUND'));
    const app = createApp();
    const res = await request(app).get('/api/fs?path=/nonexistent').set('Authorization', auth);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 'path_not_found', message: 'nope', error: 'nope' });
  });

  it('maps FORBIDDEN to 403', async () => {
    vi.mocked(fsBrowser.listDirectory).mockRejectedValueOnce(new FsBrowserError('nope', 'FORBIDDEN'));
    const app = createApp();
    const res = await request(app).get('/api/fs?path=/root').set('Authorization', auth);
    expect(res.status).toBe(403);
  });

  it('maps NOT_A_DIRECTORY to 400', async () => {
    vi.mocked(fsBrowser.listDirectory).mockRejectedValueOnce(new FsBrowserError('nope', 'NOT_A_DIRECTORY'));
    const app = createApp();
    const res = await request(app).get('/api/fs?path=/etc/hosts').set('Authorization', auth);
    expect(res.status).toBe(400);
  });

  it('maps PERMISSION_PENDING to 503 with the folder the host is asking about', async () => {
    vi.mocked(fsBrowser.listDirectory).mockRejectedValueOnce(new FsBrowserError('waiting', 'PERMISSION_PENDING', '/Users/me/Documents'));
    const app = createApp();
    const res = await request(app).get('/api/fs?path=~/Documents').set('Authorization', auth);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'path_permission_pending', params: { folder: '/Users/me/Documents' } });
  });

  it('an unexpected (non-FsBrowserError) error propagates to the generic 500 handler', async () => {
    vi.mocked(fsBrowser.listDirectory).mockRejectedValueOnce(new Error('disk on fire'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp();
    const res = await request(app).get('/api/fs').set('Authorization', auth);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ code: 'internal_error', message: 'internal server error', error: 'internal server error' });
    consoleErrorSpy.mockRestore();
  });
});

 describe('GET /api/fs marks (filesystem_marks)', () => {
  it('puts each folder\'s marks on its entry, and none on a folder with none', async () => {
    vi.mocked(fsBrowser.listDirectory).mockResolvedValueOnce({ path: '/w', parent: '/', entries: [{ name: 'app', path: '/w/app' }, { name: 'docs', path: '/w/docs' }] });
    vi.mocked(folderMarker().marks).mockResolvedValueOnce(new Map([['/w/app', { repo: {}, project: { id: 'p1' }, sessions: { count: 2, lastAt: '2026-11-16T00:00:00.000Z' } }]]));
    const res = await request(createApp()).get('/api/fs?path=/w').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(folderMarker().marks).toHaveBeenCalledWith('/w', ['/w/app', '/w/docs']);
    expect(res.body.entries).toEqual([
      { name: 'app', path: '/w/app', marks: { repo: {}, project: { id: 'p1' }, sessions: { count: 2, lastAt: '2026-11-16T00:00:00.000Z' } } },
      { name: 'docs', path: '/w/docs' },
    ]);
  });

  it('lists the folders without marks when they can\'t be told', async () => {
    vi.mocked(fsBrowser.listDirectory).mockResolvedValueOnce({ path: '/w', parent: '/', entries: [{ name: 'app', path: '/w/app' }] });
    vi.mocked(folderMarker().marks).mockRejectedValueOnce(new Error('registry'));
    const res = await request(createApp()).get('/api/fs?path=/w').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([{ name: 'app', path: '/w/app' }]);
  });
});

describe('GET /api/fs/info', () => {
  it('requires a login', async () => {
    expect((await request(createApp()).get('/api/fs/info?path=/w')).status).toBe(401);
  });

  it('takes only an absolute path', async () => {
    const res = await request(createApp()).get('/api/fs/info?path=w').set('Authorization', auth);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('answers the folder\'s info', async () => {
    const info = { path: '/w/app', repo: { top: '/w/app', branch: 'main', changes: 0, worktreeOf: null, worktrees: [] }, project: { id: 'p1' }, sessions: null };
    vi.mocked(folderMarker().info).mockResolvedValueOnce(info);
    const res = await request(createApp()).get('/api/fs/info?path=/w/app').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(info);
    expect(vi.mocked(folderMarker().info).mock.calls[0]?.[0]).toBe('/w/app');
  });
});

describe('the shortcuts and pins (folder_shortcuts)', () => {
  const answer = { pins: [{ path: '/w/app', name: 'app' }], frequent: [{ path: '/w/api', name: 'api', marks: { repo: {} } }] };

  it('requires auth', async () => {
    expect((await request(createApp()).get('/api/fs/shortcuts')).status).toBe(401);
    expect((await request(createApp()).post('/api/fs/pins').send({ path: '/w' })).status).toBe(401);
  });

  it('answers the shortcuts', async () => {
    vi.mocked(folderShortcuts().shortcuts).mockResolvedValueOnce(answer);
    const res = await request(createApp()).get('/api/fs/shortcuts').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(answer);
  });

  it('pins a folder before another, the paths cleaned; unpins one', async () => {
    vi.mocked(folderShortcuts().pin).mockResolvedValueOnce(answer);
    const res = await request(createApp()).post('/api/fs/pins').set('Authorization', auth).send({ path: '/w/app/', before: '/w/api' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(answer);
    expect(folderShortcuts().pin).toHaveBeenCalledWith('/w/app', '/w/api');
    vi.mocked(folderShortcuts().unpin).mockResolvedValueOnce({ pins: [], frequent: [] });
    const gone = await request(createApp()).delete('/api/fs/pins?path=/w/app').set('Authorization', auth);
    expect(gone.status).toBe(200);
    expect(folderShortcuts().unpin).toHaveBeenCalledWith('/w/app');
  });

  it('refuses a path that isn\'t absolute: 400', async () => {
    for (const body of [{ path: 'w/app' }, { path: '/w/app', before: 'w' }, {}]) {
      const res = await request(createApp()).post('/api/fs/pins').set('Authorization', auth).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    }
    expect((await request(createApp()).delete('/api/fs/pins').set('Authorization', auth)).status).toBe(400);
    expect(folderShortcuts().pin).not.toHaveBeenCalled();
  });

  it('says 409 folder_pins_full past the limit, 404 path_not_found for what isn\'t a folder', async () => {
    vi.mocked(folderShortcuts().pin).mockRejectedValueOnce(new PinsFull());
    const full = await request(createApp()).post('/api/fs/pins').set('Authorization', auth).send({ path: '/w/app' });
    expect(full.status).toBe(409);
    expect(full.body.code).toBe('folder_pins_full');
    expect(full.body.params).toEqual({ limit: '30' });
    vi.mocked(folderShortcuts().pin).mockRejectedValueOnce(new NotAFolder('/w/file'));
    const notFolder = await request(createApp()).post('/api/fs/pins').set('Authorization', auth).send({ path: '/w/file' });
    expect(notFolder.status).toBe(404);
    expect(notFolder.body.code).toBe('path_not_found');
  });
});

describe('GET /api/fs/search', () => {
  it('requires auth', async () => {
    expect((await request(createApp()).get('/api/fs/search?path=/work&query=leaf')).status).toBe(401);
    expect(fsBrowser.searchDirectories).not.toHaveBeenCalled();
  });
  it('returns search completeness to the authenticated operator', async () => {
    const result = { path: '/work', entries: [], complete: true, incompleteReasons: [] };
    vi.mocked(fsBrowser.searchDirectories).mockResolvedValueOnce(result);
    const res = await request(createApp()).get('/api/fs/search?path=/work&query=leaf').set('Authorization', auth);
    expect(res.status).toBe(200); expect(res.body).toEqual(result);
  });
  it('requires bounded string query and path', async () => {
    for (const query of [{ path: '/' }, { path: '/', query: '' }, { path: '/', query: 'x'.repeat(1025) }, { path: '/', query: '\0' }]) {
      expect((await request(createApp()).get('/api/fs/search').set('Authorization', auth).query(query)).status).toBe(400);
    }
    expect(vi.mocked(fsBrowser.searchDirectories)).not.toHaveBeenCalled();
  });
  it('passes a path query through as typed, leading slash and spaces included', async () => {
    vi.mocked(fsBrowser.searchDirectories).mockResolvedValueOnce({ path: '/work', entries: [], complete: true, incompleteReasons: [] });
    await request(createApp()).get('/api/fs/search').set('Authorization', auth).query({ path: '/work', query: '/doc /src/comp' });
    expect(vi.mocked(fsBrowser.searchDirectories).mock.calls[0]!.slice(0, 2)).toEqual(['/work', '/doc /src/comp']);
  });
  it('returns provider completeness and gives provider cancellation signal', async () => {
    const result = { path: '/work', entries: [], complete: false, incompleteReasons: ['limit' as const] };
    vi.mocked(fsBrowser.searchDirectories).mockResolvedValue(result);
    const res = await request(createApp()).get('/api/fs/search').set('Authorization', auth).query({ path: '/work', query: 'leaf' });
    expect(res.status).toBe(200); expect(res.body).toEqual(result);
    expect(vi.mocked(fsBrowser.searchDirectories).mock.calls[0][2]?.signal).toBeInstanceOf(AbortSignal);
  });
  it('cancels traversal when the client disconnects', async () => {
    let observed!: AbortSignal;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let cancelled!: () => void;
    const aborted = new Promise<void>(resolve => { cancelled = resolve; });
    vi.mocked(fsBrowser.searchDirectories).mockImplementation((_path, _query, options) => {
      observed = options!.signal!; started();
      return new Promise(resolve => observed.addEventListener('abort', () => { cancelled(); resolve({ path: '/', entries: [], complete: false, incompleteReasons: ['limit'] }); }, { once: true }));
    });
    const server = createServer(createApp());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const controller = new AbortController();
    const response = fetch(`http://127.0.0.1:${address.port}/api/fs/search?path=/&query=leaf`, { signal: controller.signal, headers: { Authorization: auth } }).catch(() => undefined);
    try { await ready; controller.abort(); await aborted; expect(observed.aborted).toBe(true); await response; }
    finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });

 });
