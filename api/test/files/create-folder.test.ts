import { mkdir, mkdtemp, realpath, rm, stat, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CreateFolderError, createFolder } from '../../src/files/create-folder.js';
import { initRepo } from '../../src/git/init.js';

// files/create-folder.ts and git/init.ts on a real temporary disk.

let dir: string;
const nothingDenied = { deniedTier: async () => null };
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-create-folder-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const refusal = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => (error instanceof CreateFolderError ? { code: error.code, reason: error.reason } : error));

describe('createFolder', () => {
  it('makes one empty folder, then git init makes it a repository', async () => {
    const made = await createFolder(dir, '輸入法', nothingDenied);
    expect(made).toEqual({ path: path.join(dir, '輸入法'), real: path.join(dir, '輸入法') });
    await initRepo(made.path);
    expect((await stat(path.join(made.path, '.git', 'HEAD'))).isFile()).toBe(true);
  });

  it('refuses a name already there, a parent not there (never recursive), a denied place, a secrets folder', async () => {
    await mkdir(path.join(dir, 'taken'));
    expect(await refusal(createFolder(dir, 'taken', nothingDenied))).toEqual({ code: 'path_exists', reason: null });
    expect(await refusal(createFolder(path.join(dir, 'missing'), 'x', nothingDenied))).toEqual({ code: 'path_not_found', reason: null });
    const denied = { deniedTier: async (target: string) => (target.endsWith('/secret') ? 'always' as const : null) };
    expect(await refusal(createFolder(dir, 'secret', denied))).toEqual({ code: 'path_forbidden', reason: 'denied' });
    expect(await refusal(createFolder(dir, '.ssh', nothingDenied))).toEqual({ code: 'path_sensitive', reason: null });
  });

  it('follows a symlinked parent to where it really is', async () => {
    await mkdir(path.join(dir, 'real'));
    await symlink(path.join(dir, 'real'), path.join(dir, 'link'));
    expect(await createFolder(path.join(dir, 'link'), 'x', nothingDenied)).toEqual({ path: path.join(dir, 'link', 'x'), real: path.join(dir, 'real', 'x') });
  });
});
