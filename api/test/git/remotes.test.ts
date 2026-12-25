import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRemotes } from '../../src/git/repo-reader.js';

// A repository's remotes (git/repo-reader.ts readRemotes, the module host's
// git.remotes): each by name with the address git fetches, insteadOf applied.

let root: string;
const run = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'hestia-remotes-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('readRemotes', () => {
  it('null outside a work tree', async () => {
    expect(await readRemotes(root)).toBeNull();
  });

  it('each remote with its address, insteadOf applied', async () => {
    run(['init', '-q']);
    run(['remote', 'add', 'origin', 'git@github-work:owner/repo.git']);
    run(['remote', 'add', 'mirror', 'gh:owner/mirror']);
    run(['config', 'url.https://github.com/.insteadOf', 'gh:']);
    expect(await readRemotes(root)).toEqual([
      { name: 'mirror', url: 'https://github.com/owner/mirror' },
      { name: 'origin', url: 'git@github-work:owner/repo.git' },
    ]);
  });

  it('none in a repository without remotes', async () => {
    run(['init', '-q']);
    expect(await readRemotes(root)).toEqual([]);
  });
});
