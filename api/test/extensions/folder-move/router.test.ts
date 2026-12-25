import { mkdir, mkdtemp, readdir, realpath, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOLDER_MOVE_VERSION, type FolderMoveBusySession, type FolderMoveResult } from '../../../src/contract/folderMove.js';
import { createFolderMoveRouter } from '../../../src/extensions/folder-move/router.js';
import type { ModuleHost } from '../../../src/module-host/types.js';
import { cleanPath, isProtected } from '../../../src/relocation/checks.js';
import { createFolderMover } from '../../../src/relocation/mover.js';

// /api/folder-move: every refusal before
// anything is written, a move that renames and then updates the owners, a
// relink that only updates them, a retry; on throwaway folders, through the
// core's mover (relocation/mover.ts) with its relocation stood in for.

let root: string;
let busy: FolderMoveBusySession[];
let runs: { mode: string; from: string; to: string }[];
let loggedIn: boolean;

const result = (move: { mode: 'move' | 'relink'; from: string; to: string }): FolderMoveResult => ({
  version: FOLDER_MOVE_VERSION, id: '00000000-0000-4000-8000-000000000001', ...move, folder: move.mode === 'move' ? 'moved' : 'linked',
  owners: [{ id: 'sessions', status: 'done', count: 2 }], complete: true, at: '2026-12-08T00:00:00.000Z',
});

function app(over: { rename?: (from: string, to: string) => Promise<void>; own?: string[] } = {}) {
  const mover = createFolderMover({
    relocation: {
      plan: async () => [{ id: 'sessions', count: 2 }],
      run: async (move, before) => { await before?.(); runs.push(move); return result(move as Parameters<typeof result>[0]); },
      retry: async (id) => (id === '00000000-0000-4000-8000-000000000001' ? result({ mode: 'relink', from: '/a', to: '/b' }) : null),
    },
    home: path.join(root, 'home'), ownFolders: () => over.own ?? [], busy: async () => busy,
    ...(over.rename ? { rename: over.rename } : {}),
  });
  const relocation: Pick<NonNullable<ModuleHost['relocation']>, 'planMove' | 'move' | 'retryMove'> = { planMove: mover.plan, move: mover.move, retryMove: mover.retry };
  const requireLogin: RequestHandler = (_req, res, next) => { if (loggedIn) next(); else res.status(403).json({ code: 'login_required' }); };
  return express().use(express.json()).use('/folder-move', createFolderMoveRouter({ relocation, requireLogin }));
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-folder-move-')));
  await mkdir(path.join(root, 'home'));
  await mkdir(path.join(root, 'old'));
  await mkdir(path.join(root, 'there'));
  busy = [];
  runs = [];
  loggedIn = true;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const at = (name: string) => path.join(root, name);
const post = (route: string, body: object, server = app()) => request(server).post(`/folder-move${route}`).send(body);

describe('folder-move refusals', () => {
  it.each([
    ['a relative path', { mode: 'move', from: 'old', to: '/x' }, 400, 'folder_move_invalid'],
    ['a path not normalized', { mode: 'move', from: '/a/../b', to: '/x' }, 400, 'folder_move_invalid'],
    ['an unknown mode', { mode: 'copy', from: '/a', to: '/b' }, 400, 'folder_move_invalid'],
    ['the same place', { mode: 'move', from: '/a/b', to: '/a/b/' }, 400, 'folder_move_invalid'],
    ['into itself', { mode: 'move', from: '/a/b', to: '/a/b/c' }, 400, 'folder_move_into_itself'],
    ['the root', { mode: 'move', from: '/', to: '/x' }, 403, 'folder_move_protected'],
    ['a system folder', { mode: 'move', from: '/usr/local/thing', to: '/usr/local/other' }, 403, 'folder_move_protected'],
  ])('refuses %s', async (_what, body, status, code) => {
    const response = await post('/plan', body);
    expect(response.status).toBe(status);
    expect(response.body.code).toBe(code);
  });

  it('refuses the home folder and Hestia\'s own folders, and what holds them', async () => {
    expect((await post('/plan', { mode: 'move', from: at('home'), to: at('home2') })).body.code).toBe('folder_move_protected');
    const own = app({ own: [path.join(at('old'), 'state')] });
    expect((await post('/plan', { mode: 'move', from: at('old'), to: at('new') }, own)).body.code).toBe('folder_move_protected');
    expect((await post('/plan', { mode: 'move', from: path.join(at('old'), 'state', 'x'), to: at('new') }, own)).body.code).toBe('folder_move_protected');
  });

  it('refuses a move whose folder isn\'t there, is a link, or whose new place is taken or has no parent', async () => {
    await symlink(at('old'), at('link'));
    expect((await post('/plan', { mode: 'move', from: at('gone'), to: at('new') })).body.code).toBe('folder_move_from_missing');
    expect((await post('/plan', { mode: 'move', from: at('link'), to: at('new') })).body.code).toBe('folder_move_from_missing');
    expect((await post('/plan', { mode: 'move', from: at('old'), to: at('there') })).body.code).toBe('folder_move_to_exists');
    expect((await post('/plan', { mode: 'move', from: at('old'), to: path.join(at('nowhere'), 'new') })).body.code).toBe('folder_move_to_parent_missing');
  });

  it('refuses a relink while the old folder is still there, or when the new one isn\'t', async () => {
    expect((await post('/plan', { mode: 'relink', from: at('old'), to: at('there') })).body.code).toBe('folder_move_from_still_there');
    expect((await post('/plan', { mode: 'relink', from: at('gone'), to: at('nowhere') })).body.code).toBe('folder_move_to_missing');
  });

  it('refuses while a session still runs in the folder, naming them', async () => {
    busy = [{ sessionId: 's1', title: 'app #1', cwd: path.join(at('old'), 'api') }];
    const response = await post('/plan', { mode: 'move', from: at('old'), to: at('new') });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'folder_move_busy', params: { count: '1' }, busy });
    expect(typeof response.body.message).toBe('string');
  });

  it('refuses a folder on another disk when rename(2) says so', async () => {
    const response = await post('/', { mode: 'move', from: at('old'), to: at('new') }, app({ rename: async () => { throw Object.assign(new Error('cross'), { code: 'EXDEV' }); } }));
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('folder_move_cross_device');
    expect(runs).toEqual([]);
  });

  it('takes only the user\'s login', async () => {
    loggedIn = false;
    expect((await post('/plan', { mode: 'move', from: at('old'), to: at('new') })).status).toBe(403);
  });
});

describe('folder-move', () => {
  it('plans without touching anything', async () => {
    const response = await post('/plan', { mode: 'move', from: at('old'), to: at('new') });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ version: FOLDER_MOVE_VERSION, mode: 'move', from: at('old'), to: at('new'), owners: [{ id: 'sessions', count: 2 }] });
    expect((await readdir(root)).sort()).toEqual(['home', 'old', 'there']);
  });

  it('moves the folder, then updates the owners', async () => {
    const response = await post('/', { mode: 'move', from: at('old'), to: at('new') });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ folder: 'moved', complete: true });
    expect((await readdir(root)).sort()).toEqual(['home', 'new', 'there']);
    expect(runs).toEqual([{ mode: 'move', from: at('old'), to: at('new') }]);
  });

  it('relinks a folder moved outside Hestia without moving anything', async () => {
    const response = await post('/', { mode: 'relink', from: at('gone'), to: at('there') });
    expect(response.body).toMatchObject({ folder: 'linked' });
    expect((await readdir(root)).sort()).toEqual(['home', 'old', 'there']);
  });

  it('retries a run, and knows no other', async () => {
    expect((await post('/00000000-0000-4000-8000-000000000001/retry', {})).body.complete).toBe(true);
    const unknown = await post('/00000000-0000-4000-8000-00000000ffff/retry', {});
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('folder_move_not_found');
  });
});

describe('checks', () => {
  it('cleans a path as written, or refuses it', () => {
    expect(cleanPath('/a/b/')).toBe('/a/b');
    expect(cleanPath('/a//b')).toBeNull();
    expect(cleanPath('/a/./b')).toBeNull();
    expect(cleanPath('a/b')).toBeNull();
  });

  it('lets a folder in the home or a temp folder move, never the folders holding them', () => {
    expect(isProtected('/Users/me/work/app', '/Users/me', [])).toBe(false);
    expect(isProtected('/var/folders/x/T/app', '/Users/me', [])).toBe(false);
    expect(isProtected('/Users', '/Users/me', [])).toBe(true);
    expect(isProtected('/var', '/Users/me', [])).toBe(true);
  });
});
