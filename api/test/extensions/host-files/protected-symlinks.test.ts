import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isWithin } from '@maderaojen/fs-guard';
import * as auth from '../../../src/auth/index.js';
import type { HostFileListing } from '../../../src/contract/hostFiles.js';
import { createHostFilesModule } from '../../../src/extensions/host-files/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { useDeniedPathsInput } from '../../../src/denied-paths/index.js';
import { darwinPrivateData, linuxPrivateData } from '../../../src/host-platform/index.js';
import { PermissionPending } from '../../../src/host-platform/protected-folders.js';
import { createApp } from '../../../src/server.js';

// A symlink into a folder the system guards (§5.4), with a fake ensure: following it must wait for the
// folder's question like the folder itself. Apart from host-files.test.ts
// because it watches realpath (a spy on node:fs/promises).

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

let base: string;
let home: string;
let guarded: string;
let work: string;
let login: string;
let granted: boolean;
let app: ReturnType<typeof createApp>;

const folderOf = (target: string) => (isWithin(target, guarded) ? guarded : null);
const get = (endpoint: string, target: string) =>
  request(app).get(`/api/host-files/${endpoint}?path=${encodeURIComponent(target)}`).set('Authorization', login);

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-host-files-guarded-')));
  home = path.join(base, 'home');
  guarded = path.join(home, 'Documents');
  work = path.join(home, 'work');
  mkdirSync(guarded, { recursive: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(path.join(guarded, 'letter.txt'), 'dear\n');
  writeFileSync(path.join(work, 'notes.md'), '# notes\n');
  symlinkSync(path.join(guarded, 'letter.txt'), path.join(work, 'letter-link'));
  symlinkSync(guarded, path.join(work, 'documents-link'));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  useDeniedPathsInput({ home, accountHomes: [], privateData: process.platform === 'darwin' ? darwinPrivateData(home) : linuxPrivateData(home) });
  login = `Bearer ${auth.issueSessionToken()}`;
  granted = false;
  const module = createHostFilesModule(createModuleHost(), {
    stateDir: path.join(base, 'state'),
    ensure: async (target) => {
      if (folderOf(target) && !granted) throw new PermissionPending(guarded);
    },
    folderOf,
    scope: { contains: async () => true },
    write: () => {},
  });
  app = createApp({ modules: [module] });
  vi.mocked(realpath).mockClear();
});

afterEach(() => {
  useDeniedPathsInput(null);
});

describe('a symlink into a guarded folder still asking', () => {
  it('content of the symlink: 503 path_permission_pending, before its realpath', async () => {
    const res = await get('content', path.join(work, 'letter-link'));
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'path_permission_pending', params: { folder: guarded } });
    expect(vi.mocked(realpath)).not.toHaveBeenCalled();
  });

  it('a file through a symlinked folder above it: 503 after the realpath, before the open', async () => {
    const res = await get('content', path.join(work, 'documents-link', 'letter.txt'));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('path_permission_pending');
  });

  it('what an unlock would open waits for the question too: 503, the symlink before its realpath, the folder above after it', async () => {
    const challenge = (target: string) => request(app).post('/api/host-files/unlock/challenge').set('Authorization', login).send({ purpose: 'unlock', path: target });
    const link = await challenge(path.join(work, 'letter-link'));
    expect([link.status, link.body.code]).toEqual([503, 'path_permission_pending']);
    expect(vi.mocked(realpath)).not.toHaveBeenCalled();
    const through = await challenge(path.join(work, 'documents-link', 'letter.txt'));
    expect([through.status, through.body.code, through.body.params]).toEqual([503, 'path_permission_pending', { folder: guarded }]);
  });

  it('listing the folder holding them: at once, target unknown, no realpath or stat of them', async () => {
    const started = Date.now();
    const res = await get('list', work);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(res.status).toBe(200);
    const byName = Object.fromEntries((res.body as HostFileListing).entries.map((entry) => [entry.name, entry]));
    expect(byName['letter-link']).toMatchObject({ type: 'symlink', target: 'unknown' });
    expect(byName['documents-link']).toMatchObject({ type: 'symlink', target: 'unknown' });
    const followed = vi.mocked(realpath).mock.calls.map(([target]) => String(target));
    expect(followed).not.toContain(path.join(work, 'letter-link'));
    expect(followed).not.toContain(path.join(work, 'documents-link'));
  });

  it('once the folder\'s question is answered, they are followed', async () => {
    granted = true;
    expect((await get('list', guarded)).status).toBe(200);
    const res = await get('list', work);
    const byName = Object.fromEntries((res.body as HostFileListing).entries.map((entry) => [entry.name, entry]));
    expect(byName['letter-link']).toMatchObject({ target: 'file' });
    expect(byName['documents-link']).toMatchObject({ target: 'dir' });
    expect((await get('content', path.join(work, 'letter-link'))).body.text).toBe('dear\n');
  });
});
