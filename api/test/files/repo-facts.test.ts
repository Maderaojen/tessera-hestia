import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { branchOf, branchOfHead, childRepoCount, gitDiskOnDisk, repoTopOf } from '../../src/files/repo-facts.js';

// files/repo-facts.ts on a real disk: git's own files written by hand (no git run).

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-repo-facts-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const repo = async (folder: string, head = 'ref: refs/heads/main\n') => {
  await mkdir(path.join(folder, '.git'), { recursive: true });
  await writeFile(path.join(folder, '.git', 'HEAD'), head);
};

describe('repo facts', () => {
  it('the branch a HEAD names; a detached one by its commit\'s first 7', () => {
    expect(branchOfHead('ref: refs/heads/feature/ime\n')).toBe('feature/ime');
    expect(branchOfHead('0123456789ABCDEF0123456789abcdef01234567\n')).toBe('0123456');
    expect(branchOfHead('garbage')).toBeNull();
  });

  it('reads a work tree\'s branch, its own or through a worktree\'s .git file', async () => {
    await repo(path.join(dir, 'app'), 'ref: refs/heads/feature/ime\n');
    await mkdir(path.join(dir, 'app', '.git', 'worktrees', 'x'), { recursive: true });
    await writeFile(path.join(dir, 'app', '.git', 'worktrees', 'x', 'HEAD'), 'ref: refs/heads/ticket/1\n');
    await mkdir(path.join(dir, 'app-x'));
    await writeFile(path.join(dir, 'app-x', '.git'), 'gitdir: ../app/.git/worktrees/x\n');
    expect(await branchOf(gitDiskOnDisk, path.join(dir, 'app'), 'dir')).toBe('feature/ime');
    expect(await branchOf(gitDiskOnDisk, path.join(dir, 'app-x'), 'file')).toBe('ticket/1');
  });

  it('finds the top of the work tree a folder is in, and how many repos a folder holds', async () => {
    await repo(path.join(dir, 'w', 'app'));
    await repo(path.join(dir, 'w', 'lib'));
    await mkdir(path.join(dir, 'w', 'app', 'src', 'deep'), { recursive: true });
    await mkdir(path.join(dir, 'w', 'notes'));
    expect(await repoTopOf(gitDiskOnDisk, path.join(dir, 'w', 'app', 'src', 'deep'))).toBe(path.join(dir, 'w', 'app'));
    expect(await repoTopOf(gitDiskOnDisk, path.join(dir, 'w', 'notes'))).toBeNull();
    expect(await childRepoCount(gitDiskOnDisk, path.join(dir, 'w'))).toBe(2);
    expect(await childRepoCount(gitDiskOnDisk, path.join(dir, 'missing'))).toBeNull();
  });
});
