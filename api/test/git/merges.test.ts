import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { __forgetKeptRangesForTests, mergeCommits, mergedPullRequests, parseCommitLines, parseMerges } from '../../src/git/merges.js';
import { git as run } from '../support/git-repo.js';

// GitHub's merge commits, as `git log --format=%H%x00%cI%x00%s%x00%b%x1e` prints them.
describe('pull requests from merge commits', () => {
  it("takes GitHub's merges with their title, and nothing else", () => {
    const out = [
      'a1\x002026-11-23T07:09:43+08:00\x00Merge pull request #209 from Maderaojen/ticket/f0acc4f0d760-group-guards\x00fix(land): joining after an overlap\n\nmore\n',
      '\nb2\x002026-11-23T06:00:00+08:00\x00Merge branch \'main\' into x\x00\n',
      '\nc3\x002026-11-23T05:00:00+08:00\x00Merge pull request #7 from someone/feature/a.b\x00\n',
      '',
    ].join('\x1e');
    expect(parseMerges(out)).toEqual([
      { number: 209, branch: 'ticket/f0acc4f0d760-group-guards', title: 'fix(land): joining after an overlap', commit: 'a1', mergedAt: '2026-11-23T07:09:43+08:00' },
      { number: 7, branch: 'feature/a.b', title: null, commit: 'c3', mergedAt: '2026-11-23T05:00:00+08:00' },
    ]);
  });
});

describe("a merge's commits", () => {
  it('reads `%h%x00%s` lines', () => {
    expect(parseCommitLines('a1b2c3d\x00fix: one\ne4f5a6b\x00feat: two\n')).toEqual([{ sha: 'a1b2c3d', subject: 'fix: one' }, { sha: 'e4f5a6b', subject: 'feat: two' }]);
    expect(parseCommitLines('')).toEqual([]);
  });
});

// A range between two commit ids never changes: the deploy timeline asks for
// its 40 deploys' ranges on every refresh, and git is asked once for each.
describe('merges read from a real repo', () => {
  let dir: string;
  const head = () => run(dir, 'rev-parse', 'HEAD');
  function merge(number: number): string {
    run(dir, 'checkout', '-q', '-b', `pr${number}`);
    run(dir, 'commit', '-q', '--allow-empty', '-m', `work ${number}`);
    run(dir, 'checkout', '-q', 'main');
    run(dir, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${number} from o/pr${number}\n\nTitle ${number}`, `pr${number}`);
    return head();
  }
  let spawned = 0;
  const count = () => { spawned += 1; };

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-merges-')));
    run(dir, 'init', '-q');
    run(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
    subscribe('child_process', count);
  });
  afterAll(async () => {
    unsubscribe('child_process', count);
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => __forgetKeptRangesForTests());

  it('asks git once for a range between two commits; a range ending at a branch is read again', async () => {
    const start = head();
    const first = merge(1);
    spawned = 0;
    const fixed = await mergedPullRequests(dir, start, first);
    expect(fixed?.map((pr) => [pr.number, pr.title])).toEqual([[1, 'Title 1']]);
    expect(await mergedPullRequests(dir, start, first)).toEqual(fixed);
    expect(spawned).toBe(1);

    expect((await mergedPullRequests(dir, start, 'main'))?.map((pr) => pr.number)).toEqual([1]);
    merge(2);
    expect((await mergedPullRequests(dir, start, 'main'))?.map((pr) => pr.number)).toEqual([1, 2]);
    expect(spawned).toBe(3);
  });

  it("keeps a merge's commits, but not a range git doesn't know", async () => {
    const start = head();
    const merged = merge(3);
    spawned = 0;
    const brought = await mergeCommits(dir, merged, 5);
    expect(brought?.commits.map((each) => each.subject)).toEqual(['work 3']);
    expect(await mergeCommits(dir, merged, 5)).toEqual(brought);
    expect(spawned).toBe(2);

    const unknown = 'f'.repeat(40);
    expect(await mergedPullRequests(dir, start, unknown)).toBeNull();
    expect(await mergedPullRequests(dir, start, unknown)).toBeNull();
    expect(spawned).toBe(4);
  });
});
