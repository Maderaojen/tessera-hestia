import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { folderWorkingState } from '../../src/git/repo-reader.js';

let dir: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir });

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'working-state-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it('a folder\'s branch and its own changed files; null outside a repo', async () => {
  expect(await folderWorkingState(dir)).toBeNull();
  git('init', '-q', '-b', 'main');
  await mkdir(path.join(dir, 'app'));
  await writeFile(path.join(dir, 'app', 'a.txt'), 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  await writeFile(path.join(dir, 'app', 'a.txt'), 'y');
  await writeFile(path.join(dir, 'b.txt'), 'x');
  const state = await folderWorkingState(path.join(dir, 'app'));
  expect(state?.branch.head).toBe('main');
  expect(state?.files.map((file) => file.path)).toEqual(['a.txt']);
});
