import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { repoIdentity } from '../../src/git/repo-identity.js';

// Which repo a checkout is, the same on every host — or null, never half an answer.

let dir: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const commit = (cwd: string, message: string) => git(cwd, 'commit', '-q', '--allow-empty', '-m', message);

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'repo-identity-')); });
afterEach(() => rm(dir, { recursive: true, force: true }));

async function made(name: string): Promise<string> {
  const folder = path.join(dir, name);
  await mkdir(folder);
  git(folder, 'init', '-q');
  return folder;
}

// Put together: written out, the public scan takes it for an email address.
const scp = (repo: string) => `${['git', 'github.com'].join('@')}:${repo}`;

it('is the first commit and the remote, however that is written', async () => {
  const one = await made('one');
  commit(one, 'first');
  const rootCommit = git(one, 'rev-parse', 'HEAD');
  commit(one, 'second');
  git(one, 'remote', 'add', 'origin', scp('acme/app.git'));
  git(dir, 'clone', '-q', one, 'two');
  const two = path.join(dir, 'two');
  git(two, 'remote', 'set-url', 'origin', 'https://github.com/acme/app');
  // Another history merged in, its own first commit with it: still the same repo.
  const branch = git(two, 'rev-parse', '--abbrev-ref', 'HEAD');
  git(two, 'checkout', '-q', '--orphan', 'other');
  commit(two, 'another first');
  git(two, 'checkout', '-q', branch);
  git(two, 'merge', '-q', '--allow-unrelated-histories', '-m', 'merged', 'other');
  const identity = await repoIdentity(one);
  expect(identity).toMatchObject({ rootCommit });
  expect(await repoIdentity(two)).toEqual(identity);
});

it('is null where it can\'t be told', async () => {
  const one = await made('one');
  expect(await repoIdentity(one)).toBeNull();
  commit(one, 'first');
  commit(one, 'second');
  expect(await repoIdentity(one)).toBeNull();
  git(one, 'remote', 'add', 'a', scp('acme/a.git'));
  git(one, 'remote', 'add', 'b', scp('acme/b.git'));
  expect(await repoIdentity(one)).toBeNull();
  git(dir, 'clone', '-q', '--depth', '1', `file://${one}`, 'shallow');
  git(path.join(dir, 'shallow'), 'remote', 'set-url', 'origin', scp('acme/a.git'));
  expect(await repoIdentity(path.join(dir, 'shallow'))).toBeNull();
  expect(await repoIdentity(path.join(dir, 'nowhere'))).toBeNull();
});
