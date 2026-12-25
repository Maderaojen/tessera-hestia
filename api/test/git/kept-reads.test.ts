import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { __forgetLandingAnswersForTests, landedIn } from '../../src/git/landing.js';
import { __forgetRepoReadsForTests, CommitNotFoundError, lastFetchAt, readCommit, readCompare, readRemotes, readStatus, repoInfo, resolveCommit } from '../../src/git/repo-reader.js';
import { listWorktrees, madeCommits } from '../../src/git/worktree.js';
import { workflowReader } from '../../src/project-workflow/index.js';
import { commit, git, originWithCheckout } from '../support/git-repo.js';

// Q-T1063: the dev backend's readers ask the same repos the same questions
// on every poll (each ticket's workflow and worktree, the git view, the
// sidebar). An answer git would give the same is kept until git's own files
// say otherwise (src/git/stamps.ts), so a round over unchanged repos starts
// no git — and a change is still seen on the next round.

let dir: string;
const NO_LAND = { PATH: '/nowhere', HOME: '/nowhere' };

// What each child was started as: the command and its first words (git's own options left out).
type Child = { spawnargs?: string[] };
let started: Child[] = [];
const count = (message: unknown) => { started.push((message as { process: Child }).process); };
const words = (child: Child) => (child.spawnargs ?? []).filter((arg, index, all) => !arg.startsWith('-') && all[index - 1] !== '-c').slice(0, 3).join(' ');
const spawnedSince = () => started.map(words);

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-kept-reads-')));
  subscribe('child_process', count);
});
afterAll(async () => {
  unsubscribe('child_process', count);
  await rm(dir, { recursive: true, force: true });
});
afterEach(() => {
  __forgetLandingAnswersForTests();
  __forgetRepoReadsForTests();
});

const TICKETS = 5;

/** GitHub (a bare repo), the host's checkout of it, and a worktree per ticket with a commit of its own. */
function setUp(name: string) {
  const { checkout, base } = originWithCheckout(dir, name);
  const tickets = Array.from({ length: TICKETS }, (_, index) => {
    const tree = path.join(dir, `${name}-worktrees`, `t${index}`);
    git(checkout, 'worktree', 'add', '-q', '-b', `ticket/t${index}`, tree);
    return { tree, branch: `ticket/t${index}`, head: commit(tree, `work ${index}`) };
  });
  return { checkout, base, tickets };
}

/** What one poll round asks about each ticket's worktree. */
async function round(checkout: string, base: string, tickets: ReturnType<typeof setUp>['tickets'], workflows = workflowReader(NO_LAND)) {
  return Promise.all(tickets.map(async ({ tree, branch, head }) => {
    const info = (await repoInfo(tree))!;
    return {
      info,
      worktrees: await listWorktrees(tree),
      workflow: await workflows(tree),
      made: await madeCommits(checkout, branch),
      remotes: await readRemotes(tree),
      fetched: await lastFetchAt(tree),
      landed: await landedIn(tree, head),
      compare: await readCompare(tree, info, base, head, 'direct'),
      commit: await readCommit(tree, info, head),
    };
  }));
}

describe('a poll round over unchanged repos', () => {
  it('starts no git the second time, and answers the same', async () => {
    const { checkout, base, tickets } = setUp('same');
    const workflows = workflowReader(NO_LAND);
    started = [];
    const first = await round(checkout, base, tickets, workflows);
    // The first time, per worktree: where it is, its default branch, its
    // workflow file, reflog, FETCH_HEAD, landing, the comparison and the
    // commit; per repo the worktree list and remotes once. (Before
    // Q-T1063 this round took 119 the first time and 90 every time after.)
    // One more per worktree since Q-T1153: whether main has its changes
    // under other ids (landing.ts equivalentIn), kept for good after.
    expect(started.length).toBeLessThanOrEqual(16 * TICKETS);

    started = [];
    const second = await round(checkout, base, tickets, workflows);
    expect(spawnedSince()).toEqual([]);
    expect(second).toEqual(first);
    expect(first[0]).toMatchObject({ made: true, landed: null, remotes: [{ name: 'origin' }], compare: { files: [] }, commit: { files: [] } });
    expect(first[0]!.worktrees.map((entry) => entry.branch)).toEqual(['main', ...tickets.map((ticket) => ticket.branch)]);
  });

  it('a kept answer handed out is the caller\'s own: changing it changes no later answer', async () => {
    const { tickets, base } = setUp('own');
    const info = (await repoInfo(tickets[0]!.tree))!;
    const compared = await readCompare(tickets[0]!.tree, info, base, tickets[0]!.head, 'direct');
    compared.files.push({ path: 'x' } as never);
    const remotes = (await readRemotes(tickets[0]!.tree))!;
    remotes.push({ name: 'x', url: 'x' });
    expect((await readCompare(tickets[0]!.tree, info, base, tickets[0]!.head, 'direct')).files).toEqual([]);
    expect(await readRemotes(tickets[0]!.tree)).toHaveLength(1);
  });
});

describe('a change is seen on the next round', () => {
  it('a new commit on a branch: its reflog and the worktree list', async () => {
    const { checkout, tickets } = setUp('moved');
    const fresh = path.join(dir, 'moved-worktrees', 'fresh');
    git(checkout, 'worktree', 'add', '-q', '-b', 'ticket/fresh', fresh);
    expect(await madeCommits(checkout, 'ticket/fresh')).toBe(false);
    const before = await listWorktrees(checkout);

    const head = commit(fresh, 'first own commit');
    expect(await madeCommits(checkout, 'ticket/fresh')).toBe(true);
    const after = await listWorktrees(tickets[0]!.tree);
    expect(after.find((entry) => entry.branch === 'ticket/fresh')?.head).toBe(head);
    expect(after).not.toEqual(before);
  });

  it('a worktree added, locked, or its folder deleted', async () => {
    const { checkout, tickets } = setUp('listed');
    expect(await listWorktrees(checkout)).toHaveLength(TICKETS + 1);
    const extra = path.join(dir, 'listed-worktrees', 'extra');
    git(checkout, 'worktree', 'add', '-q', '-b', 'extra', extra);
    expect((await listWorktrees(checkout)).map((entry) => entry.path)).toContain(extra);

    git(checkout, 'worktree', 'lock', extra);
    expect((await listWorktrees(checkout)).find((entry) => entry.path === extra)?.locked).toBe(true);

    await rm(tickets[1]!.tree, { recursive: true, force: true });
    expect((await listWorktrees(checkout)).find((entry) => entry.path === tickets[1]!.tree)?.prunable).toBe(true);
  });

  it('a remote added', async () => {
    const { checkout } = setUp('remotes');
    expect((await readRemotes(checkout))!.map((remote) => remote.name)).toEqual(['origin']);
    git(checkout, 'remote', 'add', 'pulsar', 'ssh://pulsar/repo.git');
    expect(await readRemotes(checkout)).toEqual([expect.objectContaining({ name: 'origin' }), { name: 'pulsar', url: 'ssh://pulsar/repo.git' }]);
  });

  it('the default branch moving: the workflow reads it again', async () => {
    const { checkout, tickets } = setUp('workflow');
    const read = workflowReader(NO_LAND);
    expect((await read(tickets[0]!.tree)).source).toBe('default');
    execFileSync('sh', ['-c', `printf '{"version":1,"land":{"run":"land"}}' > hestia.workflow.json`], { cwd: checkout });
    git(checkout, 'add', 'hestia.workflow.json');
    commit(checkout, 'workflow');
    expect(await read(tickets[0]!.tree)).toMatchObject({ source: 'file', workflow: { land: { run: 'land' } } });
  });

  it('a folder that becomes a repo of its own, or is gone', async () => {
    const { checkout } = setUp('place');
    const sub = path.join(checkout, 'sub');
    await mkdir(sub);
    expect(await repoInfo(sub)).toEqual({ toplevel: checkout, prefix: 'sub/' });
    git(sub, 'init', '-q');
    expect(await repoInfo(sub)).toEqual({ toplevel: sub, prefix: '' });
    await rm(sub, { recursive: true, force: true });
    await expect(repoInfo(sub)).rejects.toThrow();
  });
});

describe('resolveCommit', () => {
  it('one git for a commit, none the second time; a missing one is not kept', async () => {
    const { checkout, base } = setUp('resolve');
    started = [];
    expect(await resolveCommit(checkout, base)).toEqual({ sha: base, parents: [] });
    expect(started).toHaveLength(1);
    expect(await resolveCommit(checkout, base)).toEqual({ sha: base, parents: [] });
    expect(started).toHaveLength(1);

    const missing = 'f'.repeat(40);
    await expect(resolveCommit(checkout, missing)).rejects.toBeInstanceOf(CommitNotFoundError);
    await expect(resolveCommit(checkout, git(checkout, 'rev-parse', 'HEAD^{tree}'))).rejects.toBeInstanceOf(CommitNotFoundError);
    started = [];
    await expect(resolveCommit(checkout, missing)).rejects.toBeInstanceOf(CommitNotFoundError);
    expect(started).toHaveLength(1);
  });
});

// Q-T1268: the Git panel read a project's status every 10 s, about seven
// git each. Its unpushed commits and its branches' fingerprint come from
// refs alone: kept while no ref, HEAD or config changed. The work tree's
// own state (status, the line counts) is read every time.
describe('a status read', () => {
  it('reads the unpushed commits and the branches again only when a ref moved', async () => {
    const { checkout, tickets } = setUp('status');
    const tree = tickets[0]!.tree;
    git(tree, 'push', '-q', '-u', 'origin', 'ticket/t0');
    const info = (await repoInfo(tree))!;
    const first = await readStatus(tree, info, tree);
    expect(first.unpushed).toEqual([]);

    started = [];
    const second = await readStatus(tree, info, tree);
    expect(spawnedSince().sort()).toEqual(['git diff .', 'git diff .', 'git status .']);
    expect(second).toEqual(first);

    // A commit of its own: unpushed, and the branches' fingerprint moves.
    const head = commit(tree, 'unpushed');
    const third = await readStatus(tree, info, tree);
    expect(third.unpushed.map((one) => one.sha)).toEqual([head]);
    expect(third.refsFingerprint).not.toBe(first.refsFingerprint);
    // Pushed (only the remote-tracking ref moves): nothing unpushed.
    git(tree, 'push', '-q', 'origin', 'ticket/t0');
    expect((await readStatus(tree, info, tree)).unpushed).toEqual([]);
    // Another branch made elsewhere moves the fingerprint too.
    const before = (await readStatus(tree, info, tree)).refsFingerprint;
    git(checkout, 'branch', 'side/nested');
    expect((await readStatus(tree, info, tree)).refsFingerprint).not.toBe(before);
  });
});
