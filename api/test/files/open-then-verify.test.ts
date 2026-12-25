import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectFdLocator, FileGuardError, type FdLocator, type OpenHooks } from '@maderaojen/fs-guard';
import { listRepoDirectory, readWorkingFile } from '../../src/files/repo-tree.js';
import { readSessionFile, readSessionImage, SessionFileError, type AllowedRoot } from '../../src/files/session-files.js';
import { loadProcessImage, ProcessImageError } from '../../src/process/images.js';

// The race the fence alone loses:
// the path is checked, then — before it is opened — another process of the
// same user swaps a folder on it for a symlink pointing out of the root.
// Every place that reads a client's (or a transcript's) path opens first
// and then verifies what it opened (fs-guard's *InsideRoot), so the swap
// answers each site's "outside" (or "changed") error and never the file
// outside. The swap happens in fs-guard's beforeOpen hook, after the check.

const PNG_INSIDE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const PNG_OUTSIDE = Buffer.concat([PNG_INSIDE, Buffer.from('outside')]);

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-open-verify-')));
  root = path.join(base, 'root');
  outside = path.join(base, 'outside');
  for (const dir of [root, outside]) {
    mkdirSync(path.join(dir, 'sub'), { recursive: true });
    writeFileSync(path.join(dir, 'sub', 'notes.txt'), dir === root ? 'inside\n' : 'OUTSIDE\n');
    writeFileSync(path.join(dir, 'sub', 'shot.png'), dir === root ? PNG_INSIDE : PNG_OUTSIDE);
    writeFileSync(path.join(dir, 'sub', dir === root ? 'mine.txt' : 'theirs.txt'), 'x');
  }
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** Swaps root/sub for a symlink to outside/sub, once, just before the open. */
function swapSub(): OpenHooks {
  let done = false;
  return {
    beforeOpen() {
      if (done) return;
      done = true;
      renameSync(path.join(root, 'sub'), path.join(root, 'sub-moved'));
      symlinkSync(path.join(outside, 'sub'), path.join(root, 'sub'));
    },
  };
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    return { value: await promise };
  } catch (error) {
    return error;
  }
}

const locators = [...new Set<FdLocator>([detectFdLocator(), 'recheck'])];

describe.each(locators)('a folder swapped for a symlink out, between the check and the open (%s)', (locator) => {
  it('repo/file: readWorkingFile answers outside', async () => {
    expect((await readWorkingFile(root, 'sub/notes.txt', { locator })).text).toBe('inside\n');
    const error = await caught(readWorkingFile(root, 'sub/notes.txt', { locator, hooks: swapSub() }));
    expect(error).toBeInstanceOf(FileGuardError);
    expect((error as FileGuardError).code).toBe('outside');
  });

  it('repo/tree: listRepoDirectory answers outside, never the other folder\'s names', async () => {
    const listed = await listRepoDirectory(root, root, false, 'sub', false, { locator });
    expect(listed.entries.map((entry) => entry.name)).toContain('mine.txt');
    const error = await caught(listRepoDirectory(root, root, false, 'sub', false, { locator, hooks: swapSub() }));
    expect(error).toBeInstanceOf(FileGuardError);
    expect((error as FileGuardError).code).toBe('outside');
  });

  it('sessions/:id/files and files/raw: readSessionFile and readSessionImage answer outside', async () => {
    const roots: AllowedRoot[] = [{ path: root, real: root, repoRoot: false, kind: 'cwd', primary: false }];
    expect((await readSessionFile('sub/notes.txt', roots, { locator })).text).toBe('inside\n');
    const read = await caught(readSessionFile('sub/notes.txt', roots, { locator, hooks: swapSub() }));
    expect(read).toBeInstanceOf(SessionFileError);
    expect((read as SessionFileError).code).toBe('outside');

    rmSync(path.join(root, 'sub'));
    renameSync(path.join(root, 'sub-moved'), path.join(root, 'sub'));
    expect((await readSessionImage('sub/shot.png', roots, { locator })).bytes).toEqual(PNG_INSIDE);
    const image = await caught(readSessionImage('sub/shot.png', roots, { locator, hooks: swapSub() }));
    expect(image).toBeInstanceOf(SessionFileError);
    expect((image as SessionFileError).code).toBe('outside');
  });

  it('a process item\'s image: loadProcessImage answers missing (the file changed)', async () => {
    const file = path.join(root, 'sub', 'shot.png');
    expect((await loadProcessImage({ source: 'file', path: file }, { locator })).bytes).toEqual(PNG_INSIDE);
    const error = await caught(loadProcessImage({ source: 'file', path: file }, { locator, hooks: swapSub() }));
    expect(error).toBeInstanceOf(ProcessImageError);
    expect((error as ProcessImageError).code).toBe('missing');
  });
});
