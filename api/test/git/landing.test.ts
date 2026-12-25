import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentBranch, headCommit } from '../../src/git/worktree.js';
import { __forgetLandingAnswersForTests, branchCommits, commitIn, commitOf, commitsSince, commitSubjects, contains, defaultBranch, equivalentIn, fetchDefault, hasChange, landedIn } from '../../src/git/landing.js';
import { commit, git, gitWithEnv, originWithCheckout } from '../support/git-repo.js';

// 「合併了沒」 asked once (src/git/landing.ts). Since ADR 0085 a pull
// request merges on GitHub, and this checkout's main only catches up when
// pulled: a commit on origin's main as last fetched has landed already.

let dir: string;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-landing-')));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** GitHub (a bare repo), the host's main checkout cloned from it, and a ticket's worktree beside it. */
function setUp(name: string) {
  const { origin, checkout: seed } = originWithCheckout(dir, name, `${name}-seed`);
  const checkout = path.join(dir, name);
  git(dir, 'clone', '-q', origin, checkout);
  const tree = path.join(dir, `${name}-ticket`);
  git(checkout, 'worktree', 'add', '-q', '-b', 'ticket/x', tree);
  return { origin, seed, checkout, tree };
}

describe('landedIn', () => {
  it('a ticket\'s commit: not landed, then landed once GitHub\'s main has it and it is fetched — before this main is pulled', async () => {
    const { seed, checkout, tree } = setUp('github');
    const work = commit(tree, 'work');
    git(tree, 'push', '-q', 'origin', 'ticket/x');
    expect(await landedIn(tree, work)).toBeNull();

    // The pull request merged on GitHub (a merge commit; the commit keeps its id).
    git(seed, 'fetch', '-q', 'origin');
    git(seed, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'origin/ticket/x');
    git(seed, 'push', '-q', 'origin', 'HEAD:main');
    expect(await landedIn(tree, work)).toBeNull(); // not fetched yet: nothing here knows

    git(checkout, 'fetch', '-q', 'origin');
    expect(git(checkout, 'rev-list', '--count', `${work}`, '^main')).toBe('1'); // this main is behind
    expect(await landedIn(tree, work)).toBe('main');
    expect(await landedIn(checkout, work)).toBe('main');
  });

  it('merged into this main, or into the branch the main checkout has out', async () => {
    const { checkout, tree } = setUp('local');
    const work = commit(tree, 'work');
    git(checkout, 'checkout', '-q', '-b', 'feature');
    git(checkout, 'merge', '-q', '--ff-only', 'ticket/x');
    expect(await landedIn(tree, work)).toBe('feature');
    git(checkout, 'checkout', '-q', 'main');
    expect(await landedIn(tree, work)).toBeNull();
    git(checkout, 'merge', '-q', '--ff-only', 'ticket/x');
    expect(await landedIn(tree, work)).toBe('main');
  });

  // 2026-12-11, Q-T1153: 「分支的每個 commit 在 main 都有等價的修改（git cherry 全為 -）時，視為已合併」.
  // A branch rebased after its pull request merged carries new ids for the same changes.
  it('landed when main has every change of it under other ids (cherry-picked, rebased after merging, squashed)', async () => {
    const { checkout, tree } = setUp('equivalent');
    const change = (cwd: string, file: string, text: string, message: string) => {
      execFileSync('sh', ['-c', `printf '%s\\n' "$1" > "$2"`, 'sh', text, file], { cwd });
      git(cwd, 'add', file);
      git(cwd, 'commit', '-q', '-m', message);
      return git(cwd, 'rev-parse', 'HEAD');
    };
    change(tree, 'a.txt', 'a', 'a');
    const picked = change(tree, 'b.txt', 'b', 'b');
    expect(await landedIn(tree, picked)).toBeNull();
    // Cherry-picked into main after other work: every commit has an equivalent there (git cherry all -).
    change(checkout, 'other.txt', 'other', 'other');
    git(checkout, 'cherry-pick', 'main..ticket/x');
    expect(git(checkout, 'cherry', 'main', picked)).toMatch(/^- [^]*\n- /);
    expect(await landedIn(tree, picked)).toBe('main');
    // A deploy of that main has it too (Q-T1268's PR moved to another): the same rule as landed, not containment alone.
    const deployed = git(checkout, 'rev-parse', 'HEAD');
    expect(await contains(tree, deployed, picked)).toBe(false);
    expect(await hasChange(tree, deployed, picked)).toBe(true);
    expect(await hasChange(tree, git(checkout, 'rev-parse', 'HEAD~3'), picked)).toBe(false);

    // Squashed into one commit on main: no single equivalent, but merging the branch changes nothing.
    git(tree, 'checkout', '-q', '-b', 'ticket/y', 'main');
    change(tree, 'c.txt', 'c', 'c');
    const squashed = change(tree, 'd.txt', 'd', 'd');
    git(checkout, 'merge', '-q', '--squash', 'ticket/y');
    git(checkout, 'commit', '-q', '-m', 'squash');
    expect(git(checkout, 'cherry', 'main', squashed)).toMatch(/^\+ /m);
    expect(await landedIn(tree, squashed)).toBe('main');

    // One change of it main hasn't: not landed.
    const more = change(tree, 'e.txt', 'e', 'e');
    expect(await landedIn(tree, more)).toBeNull();
  });

  // Can't tell is not no (Q-T1153 review): an answer git failed to give is asked again next time.
  it('a failed git is not kept as "not merged": asked again, the real answer then', async () => {
    const { checkout, tree } = setUp('unknown-equivalence');
    execFileSync('sh', ['-c', 'echo a > a.txt'], { cwd: tree });
    git(tree, 'add', 'a.txt');
    git(tree, 'commit', '-q', '-m', 'a');
    commit(checkout, 'other');
    git(checkout, 'cherry-pick', 'main..ticket/x');
    const head = git(tree, 'rev-parse', 'HEAD');
    // Both ids known first, so only the comparison itself meets the broken git.
    expect(await commitOf(tree, 'refs/heads/main')).not.toBe('');
    expect(await commitOf(tree, head)).toBe(head);
    const config = path.join(checkout, '.git', 'config');
    git(checkout, 'config', 'core.repositoryformatversion', '99');
    const logged = console.error;
    console.error = () => {};
    try {
      expect(await equivalentIn(tree, 'refs/heads/main', head)).toBe(false);
    } finally {
      console.error = logged;
      // git itself refuses the repo now: put the line back by hand.
      await writeFile(config, (await readFile(config, 'utf8')).replace('repositoryformatversion = 99', 'repositoryformatversion = 0'));
    }
    expect(await equivalentIn(tree, 'refs/heads/main', head)).toBe(true);
  });

  it('null for a commit the repo doesn\'t know', async () => {
    const { tree } = setUp('unknown');
    expect(await landedIn(tree, '0123456789abcdef0123456789abcdef01234567')).toBeNull();
  });
});

describe('defaultBranch', () => {
  it('origin\'s HEAD when it names one, else the usual names a branch has — origin\'s count too', async () => {
    const { checkout } = setUp('names');
    expect(await defaultBranch(checkout)).toBe('main');
    git(checkout, 'checkout', '-q', '-b', 'other');
    git(checkout, 'branch', '-q', '-D', 'main');
    expect(await defaultBranch(checkout)).toBe('main'); // origin/main is still there
    expect(await defaultBranch(checkout, new Set(['other']))).toBeNull(); // the history's own: local branches only
  });
});

// Asked for every session every few seconds (Q-T1003): asked again with
// nothing changed, no git runs; any change to what git reads them from
// (a branch moved, packed, the main checkout switched, origin's HEAD set)
// is seen at once.
describe('asked again', () => {
  let spawned = 0;
  const count = () => { spawned += 1; };
  beforeAll(() => subscribe('child_process', count));
  afterAll(() => unsubscribe('child_process', count));

  it('the default branch and whether a commit landed: no git until something changes, then the new answer', async () => {
    __forgetLandingAnswersForTests();
    const { checkout, tree } = setUp('again');
    const work = commit(tree, 'work');
    expect(await defaultBranch(tree)).toBe('main');
    expect(await defaultBranch(checkout)).toBe('main');
    expect(await landedIn(tree, work)).toBeNull();
    spawned = 0;
    expect(await defaultBranch(tree)).toBe('main');
    expect(await defaultBranch(checkout)).toBe('main');
    expect(await landedIn(tree, work)).toBeNull();
    expect(spawned).toBe(0);

    // The main checkout's main moves to it.
    git(checkout, 'merge', '-q', '--ff-only', 'ticket/x');
    expect(await landedIn(tree, work)).toBe('main');
    // Packed (the loose file gone), then the main checkout switches.
    git(checkout, 'pack-refs', '--all');
    expect(await landedIn(tree, work)).toBe('main');
    git(checkout, 'checkout', '-q', '-b', 'side', 'main~1');
    git(checkout, 'branch', '-q', '-f', 'main', 'side');
    expect(await landedIn(tree, work)).toBeNull();

    // origin's HEAD names another branch.
    git(checkout, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git(checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/dev');
    expect(await defaultBranch(tree)).toBe('dev');
    expect(await contains(tree, 'refs/heads/ticket/x', work)).toBe(true);
    spawned = 0;
    expect(await contains(tree, 'refs/heads/ticket/x', work)).toBe(true);
    expect(spawned).toBe(0);
    commit(tree, 'more');
    expect(await contains(tree, 'refs/heads/ticket/x', work)).toBe(true);
    expect(await contains(tree, 'refs/heads/main', git(tree, 'rev-parse', 'HEAD'))).toBe(false);
  });
});

describe('a checkout\'s HEAD asked again', () => {
  let spawned = 0;
  const count = () => { spawned += 1; };
  beforeAll(() => subscribe('child_process', count));
  afterAll(() => unsubscribe('child_process', count));

  it('its commit and branch: no git while HEAD and its branch are as they were; a commit, a switch or a detach shows at once', async () => {
    const { tree } = setUp('head');
    expect(await headCommit(tree)).toBe(git(tree, 'rev-parse', 'HEAD'));
    expect(await currentBranch(tree)).toBe('ticket/x');
    spawned = 0;
    await headCommit(tree);
    await currentBranch(tree);
    expect(spawned).toBe(0);
    const next = commit(tree, 'next');
    expect(await headCommit(tree)).toBe(next);
    git(tree, 'checkout', '-q', '-b', 'ticket/y');
    expect(await currentBranch(tree)).toBe('ticket/y');
    const onY = commit(tree, 'on y');
    expect(await headCommit(tree)).toBe(onY);
    git(tree, 'checkout', '-q', '--detach', 'HEAD~1');
    expect(await currentBranch(tree)).toBeNull();
    expect(await headCommit(tree)).toBe(git(tree, 'rev-parse', 'HEAD'));
  });
});

describe('fetchDefault', () => {
  it('brings origin\'s main as known here up to date, and nothing else: this main and its checkout stay', async () => {
    const { seed, checkout, tree } = setUp('fetch');
    const work = commit(tree, 'work');
    git(tree, 'push', '-q', 'origin', 'ticket/x');
    git(seed, 'fetch', '-q', 'origin');
    git(seed, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'origin/ticket/x');
    git(seed, 'push', '-q', 'origin', 'HEAD:main');
    const main = git(checkout, 'rev-parse', 'main');
    expect(await landedIn(tree, work)).toBeNull();
    expect(await fetchDefault(tree)).toBe(true);
    expect(await landedIn(tree, work)).toBe('main');
    expect(git(checkout, 'rev-parse', 'main')).toBe(main);
    expect(git(checkout, 'status', '--porcelain')).toBe('');
    expect(git(checkout, 'tag', '--list')).toBe('');
  });

  it('false in a repo with no origin', async () => {
    const lone = path.join(dir, 'lone');
    git(dir, 'init', '-q', lone);
    commit(lone, 'init');
    expect(await fetchDefault(lone)).toBe(false);
  });
});

// What a ticket's branch carries (ADR 0093 §4, the ledger's `committed`):
// its commits since it left the default branch, oldest first, with their
// subjects; and any commits' subjects by their ids.
describe('branchCommits and commitSubjects', () => {
  it('lists the branch\'s own commits with their subjects, not the default branch\'s; names commits by id', async () => {
    const { tree } = setUp('commits');
    const one = commit(tree, '第一個改動');
    const two = commit(tree, 'second change');
    expect(await branchCommits(tree, two)).toEqual([{ sha: one, subject: '第一個改動' }, { sha: two, subject: 'second change' }]);
    expect(await commitSubjects(tree, [two, 'deadbeef00'])).toEqual([{ sha: two, subject: 'second change' }]);
    expect(await commitSubjects(dir, [two])).toBeNull();
  });
});

// The ledger's cross-check: the commits a
// ticket's branch got while a session had it, by the committer's time.
describe('commitsSince', () => {
  it('lists the branch\'s commits since its base committed at the time or later, from any checkout of the repo', async () => {
    const { checkout, tree } = setUp('since');
    const base = git(tree, 'rev-parse', 'HEAD');
    const at = (iso: string) => ({ ...process.env, GIT_COMMITTER_DATE: iso, GIT_AUTHOR_DATE: iso });
    const commitAt = (message: string, iso: string) => {
      gitWithEnv(at(iso), tree, 'commit', '-q', '--allow-empty', '-m', message);
      return git(tree, 'rev-parse', 'HEAD');
    };
    commitAt('before the claim', '2026-11-21T10:00:00Z');
    const after = commitAt('after the claim', '2026-11-21T12:00:05Z');
    expect(await commitsSince(checkout, 'ticket/x', '2026-11-21T12:00:00.000Z', base)).toEqual([after]);
    // No base kept: since it left the default branch.
    expect(await commitsSince(tree, 'ticket/x', '2026-11-21T12:00:00.000Z', null)).toEqual([after]);
    expect(await commitsSince(tree, 'ticket/x', '2026-11-21T13:00:00.000Z', base)).toEqual([]);
    expect(await commitsSince(tree, 'ticket/x', 'not a time', base)).toBeNull();
  });
});

describe('commitIn', () => {
  it('finds a commit by a short id too, with when it was committed, its worktree gone; null when the repo hasn\'t it', async () => {
    const { checkout, tree } = setUp('commit-in');
    const env = { ...process.env, GIT_COMMITTER_DATE: '2026-11-21T12:00:05Z', GIT_AUTHOR_DATE: '2026-11-01T00:00:00Z' };
    gitWithEnv(env, tree, 'commit', '-q', '--allow-empty', '-m', 'rebased');
    const sha = git(tree, 'rev-parse', 'HEAD');
    git(checkout, 'worktree', 'remove', '--force', tree);
    expect(await commitIn(checkout, sha.slice(0, 9))).toEqual({ sha, at: '2026-11-21T12:00:05.000Z' });
    expect(await commitIn(checkout, 'facefacefacefacefacefacefacefacefaceface')).toBeNull();
    expect(await commitIn(checkout, '--all')).toBeNull();
    expect(await commitIn(path.join(dir, 'nowhere'), sha)).toBeNull();
  });
});

// A ticket that lands in two pull requests (the user saw PR #173 merged and
// 「已經上 dev」 while its web half was still only in its worktree): what its
// worktree has that neither its latest pull request nor the default branch has.
