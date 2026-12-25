import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changedFilesOf } from '../../src/git/changed-files.js';

// The files some commits changed (git/changed-files.ts, the module host's
// git.changedFiles): for the ledger's rules written, paths from the repo's root.

let root: string;
const run = (args: string[], cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (file: string, message: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), message);
  run(['add', file]);
  run(['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', message]);
  return run(['rev-parse', 'HEAD']);
};

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'hestia-changed-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('changedFilesOf', () => {
  it('null outside a work tree', async () => {
    expect(await changedFilesOf(root, ['3f2a9c1'])).toBeNull();
  });

  it('each commit\'s files from the root, the first commit too, an unknown one left out', async () => {
    run(['init', '-q']);
    const first = commit('README.md', 'one');
    const second = commit('docs/specs/a.md', 'two');
    mkdirSync(path.join(root, 'web'));
    const files = await changedFilesOf(path.join(root, 'web'), [first, second.slice(0, 7), 'deadbeef', 'not a sha']);
    expect(files?.sort()).toEqual(['README.md', 'docs/specs/a.md']);
  });
});
