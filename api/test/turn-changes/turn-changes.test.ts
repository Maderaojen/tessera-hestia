import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readCompare, readDiff, repoInfo } from '../../src/git/repo-reader.js';
import { git as runGit } from '../../src/git/run.js';
import { noteTurnStarted } from '../../src/turn-changes/index.js';
import { readChangeScopes } from '../../src/turn-changes/scopes.js';
import { listTurnSnapshots, pruneTurnSnapshots, recordTurnSnapshot, snapshotNow } from '../../src/turn-changes/snapshots.js';
import { git } from '../support/git-repo.js';

// Every git command passes through, counted (the scopes' cache).
vi.mock('../../src/git/run.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/git/run.js')>();
  return { ...actual, git: vi.fn(actual.git) };
});

// The change scopes 第 N 輪 and 這段對話 (src/turn-changes/): the host
// snapshots the checkout as each turn starts; a turn is its snapshot
// against the next one's (or the work tree now).

let dir: string;
const CONVERSATION = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-turn-changes-')));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A repo on main with a.txt (two lines) and a .gitignore'd build folder. */
async function repo(name: string): Promise<string> {
  const top = path.join(dir, name);
  await mkdir(top);
  git(top, 'init', '-q');
  await writeFile(path.join(top, 'a.txt'), 'one\ntwo\n');
  await writeFile(path.join(top, '.gitignore'), 'build/\n');
  git(top, 'add', '.');
  git(top, 'commit', '-q', '-m', 'init');
  return top;
}

const files = async (top: string, base: string, head: string) => {
  const info = (await repoInfo(top))!;
  return (await readCompare(top, info, base, head, 'direct')).files.map((file) => [file.path, file.status, file.additions, file.deletions]);
};

describe('turn snapshots', () => {
  it('a clean tree is HEAD: now is HEAD itself, a turn\'s snapshot has HEAD\'s tree', async () => {
    const top = await repo('clean');
    const head = git(top, 'rev-parse', 'HEAD');
    expect(await snapshotNow(top)).toBe(head);
    const turn = await recordTurnSnapshot(top, CONVERSATION, null);
    expect(turn?.turn).toBe(1);
    expect(git(top, 'rev-parse', `${turn!.sha}^{tree}`)).toBe(git(top, 'rev-parse', 'HEAD^{tree}'));
    expect(git(top, 'rev-parse', `refs/hestia/turns/${CONVERSATION}/1`)).toBe(turn!.sha);
  });

  it('takes untracked files, leaves ignored ones out, and never touches the index or the work tree', async () => {
    const top = await repo('untracked');
    await writeFile(path.join(top, 'a.txt'), 'one\ntwo\nthree\n');
    git(top, 'add', 'a.txt');
    await writeFile(path.join(top, 'new.txt'), 'hello\n');
    await mkdir(path.join(top, 'build'));
    await writeFile(path.join(top, 'build', 'out.js'), 'x\n');
    const before = git(top, 'status', '--porcelain');
    const now = await snapshotNow(top);
    expect(git(top, 'status', '--porcelain')).toBe(before);
    expect(before).toContain('?? new.txt');
    expect(await files(top, git(top, 'rev-parse', 'HEAD'), now)).toEqual([
      ['a.txt', 'modified', 1, 0],
      ['new.txt', 'added', 1, 0],
    ]);
  });

  it('sees a file changed in the same instant the index was written, the size kept (git\'s racy entries)', async () => {
    // 2026-12-08: on a busy Linux host a turn's edit to a.txt (same size, in the timestamp tick the index
    // was written in) went unseen: the snapshot's copy of the index had a newer mtime, so git trusted the
    // cached stats it checks against the real index. Here the tick is made by hand: one second for the
    // file and the index, ctime and the sub-second left out (core.checkStat=minimal, as a coarse clock).
    const top = await repo('racy');
    git(top, 'config', 'core.checkStat', 'minimal');
    git(top, 'config', 'core.trustctime', 'false');
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    await utimes(path.join(top, 'a.txt'), at, at);
    git(top, 'add', 'a.txt'); // the index keeps a.txt's stats at `at`
    await writeFile(path.join(top, 'a.txt'), 'one\nTWO\n');
    await utimes(path.join(top, 'a.txt'), at, at);
    await utimes(path.join(top, '.git', 'index'), at, at);
    // (No `git status` here: it would refresh the real index and hide the case.)
    const now = await snapshotNow(top);
    expect(await files(top, git(top, 'rev-parse', 'HEAD'), now)).toEqual([['a.txt', 'modified', 1, 1]]);
  });

  it('leaves out untracked files over 5 MB, takes one of exactly 5 MB and tracked ones of any size', async () => {
    const top = await repo('big');
    const limit = 5 * 1024 * 1024;
    await writeFile(path.join(top, 'tracked.bin'), Buffer.alloc(16));
    git(top, 'add', 'tracked.bin');
    git(top, 'commit', '-q', '-m', 'tracked');
    await writeFile(path.join(top, 'tracked.bin'), Buffer.alloc(limit + 1, 1));
    await mkdir(path.join(top, 'media'));
    await writeFile(path.join(top, 'media', 'clip [1].mov'), Buffer.alloc(limit + 1, 2));
    await writeFile(path.join(top, 'edge.bin'), Buffer.alloc(limit, 3));
    await writeFile(path.join(top, 'note.txt'), 'small\n');
    const now = await snapshotNow(top);
    expect((await files(top, git(top, 'rev-parse', 'HEAD'), now)).map(([file, status]) => [file, status])).toEqual([
      ['edge.bin', 'added'],
      ['note.txt', 'added'],
      ['tracked.bin', 'modified'],
    ]);
    // The work tree and the real index are as they were (the helper trims the leading space).
    expect(git(top, 'status', '--porcelain')).toBe('M tracked.bin\n?? edge.bin\n?? media/\n?? note.txt');
  });
});

describe('readChangeScopes', () => {
  it('two turns: each turn against the next, the conversation against now, with their diffs', async () => {
    const top = await repo('turns');
    const info = (await repoInfo(top))!;
    const first = await recordTurnSnapshot(top, CONVERSATION, '2026-12-02T01:00:00.000Z');
    // Turn 1 changes a.txt and adds an untracked file.
    await writeFile(path.join(top, 'a.txt'), 'one\nTWO\n');
    await writeFile(path.join(top, 'b.txt'), 'b1\n');
    const second = await recordTurnSnapshot(top, CONVERSATION, null);
    // Turn 2 (still going) deletes a.txt and adds a line to b.txt.
    await unlink(path.join(top, 'a.txt'));
    await writeFile(path.join(top, 'b.txt'), 'b1\nb2\n');

    const scopes = await readChangeScopes(top, info, top, CONVERSATION);
    expect(scopes.turns.map(({ turn, base, head, files: count, additions, deletions, messageAt }) => ({ turn, base, head, count, additions, deletions, messageAt }))).toEqual([
      { turn: 1, base: first!.sha, head: second!.sha, count: 2, additions: 2, deletions: 1, messageAt: '2026-12-02T01:00:00.000Z' },
      { turn: 2, base: second!.sha, head: scopes.now, count: 2, additions: 1, deletions: 2, messageAt: null },
    ]);
    expect(await files(top, first!.sha, second!.sha)).toEqual([['a.txt', 'modified', 1, 1], ['b.txt', 'added', 1, 0]]);
    expect(await files(top, second!.sha, scopes.now)).toEqual([['a.txt', 'deleted', 0, 2], ['b.txt', 'modified', 1, 0]]);

    expect(scopes.conversation).toMatchObject({ base: first!.sha, head: scopes.now, files: 2, sinceTurn: 1, since: first!.at });
    expect(await files(top, first!.sha, scopes.now)).toEqual([['a.txt', 'deleted', 0, 2], ['b.txt', 'added', 2, 0]]);

    const diff = await readDiff(top, info, { path: 'b.txt', orig: null, mode: 'range', commit: null, base: second!.sha, head: scopes.now, range: 'direct', exists: true });
    expect(diff.hunks.flatMap((hunk) => hunk.lines.map((line) => [line.kind, line.text]))).toEqual([['context', 'b1'], ['add', 'b2']]);
    // On main itself there is no branch to compare.
    expect(scopes.branch).toBeNull();
  });

  it('the branch scope: the checked-out branch against where it left main, commits only', async () => {
    const top = await repo('branch');
    const fork = git(top, 'rev-parse', 'HEAD');
    git(top, 'checkout', '-q', '-b', 'ticket/x');
    await writeFile(path.join(top, 'c.txt'), 'c\n');
    git(top, 'add', 'c.txt');
    git(top, 'commit', '-q', '-m', 'c');
    await writeFile(path.join(top, 'uncommitted.txt'), 'u\n');
    const scopes = await readChangeScopes(top, (await repoInfo(top))!, top, CONVERSATION);
    expect(scopes.branch).toEqual({ base: fork, head: git(top, 'rev-parse', 'HEAD'), files: 1, additions: 1, deletions: 0, name: 'ticket/x', against: 'main', againstRef: 'main' });
    expect(scopes.turns).toEqual([]);
    expect(scopes.conversation).toBeNull();
  });

  it('turns taken of another checkout of the same repo are not this one\'s', async () => {
    const top = await repo('worktrees');
    const other = path.join(dir, 'worktrees-other');
    git(top, 'worktree', 'add', '-q', '-b', 'other', other);
    await recordTurnSnapshot(other, CONVERSATION, null);
    await recordTurnSnapshot(top, CONVERSATION, null);
    const scopes = await readChangeScopes(top, (await repoInfo(top))!, top, CONVERSATION);
    expect(scopes.turns.map((turn) => turn.turn)).toEqual([2]);
  });
});

describe('the scopes\' cache', () => {
  it('reading the scopes again compares only the pairs that end at the work tree now', async () => {
    const top = await repo('cache');
    const info = (await repoInfo(top))!;
    for (let turn = 1; turn <= 5; turn += 1) {
      await writeFile(path.join(top, 'a.txt'), `one\nturn ${turn}\n`);
      await recordTurnSnapshot(top, CONVERSATION, null);
    }
    const diffTrees = () => vi.mocked(runGit).mock.calls.filter(([, args]) => args[0] === 'diff-tree').length;
    const before = diffTrees();
    const first = await readChangeScopes(top, info, top, CONVERSATION);
    // Five turns and the conversation; on main, no branch scope.
    expect(diffTrees() - before).toBe(6);
    await writeFile(path.join(top, 'a.txt'), 'one\nlater\n');
    const middle = diffTrees();
    const again = await readChangeScopes(top, info, top, CONVERSATION);
    // Turns 1–4 are two snapshots each: kept. Turn 5 and the conversation end at now.
    expect(diffTrees() - middle).toBe(2);
    expect(again.turns.slice(0, 4)).toEqual(first.turns.slice(0, 4));
    expect(again.turns[4]).toMatchObject({ turn: 5, files: 1, additions: 1, deletions: 1 });
  });
});

describe('pruning', () => {
  it('removes snapshots past the retention, keeping each conversation\'s latest', async () => {
    const top = await repo('prune');
    const long = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await recordTurnSnapshot(top, CONVERSATION, null, long);
    await recordTurnSnapshot(top, CONVERSATION, null, long);
    await recordTurnSnapshot(top, OTHER, null, long);
    // Recording a new turn prunes: turn 1 and 2 go, OTHER's only one stays.
    await recordTurnSnapshot(top, CONVERSATION, null);
    expect((await listTurnSnapshots(top)).map((snapshot) => [snapshot.conversationId, snapshot.turn])).toEqual([
      [CONVERSATION, 3],
      [OTHER, 1],
    ]);
    expect(await pruneTurnSnapshots(top)).toBe(0);
  });
});

describe('noteTurnStarted', () => {
  it('records the session\'s checkout in order, the conversation\'s turns counting up', async () => {
    const top = await repo('noted');
    const session = { cwd: dir, workspace: { root: top, branch: 'main', linkedWorktree: false, defaultBranch: true } };
    await Promise.all([noteTurnStarted(session, CONVERSATION, null), noteTurnStarted(session, CONVERSATION, null)]);
    expect((await listTurnSnapshots(top, CONVERSATION)).map((snapshot) => snapshot.turn)).toEqual([1, 2]);
  });

  it('a folder that isn\'t a git work tree gets no snapshot and no error', async () => {
    const plain = path.join(dir, 'plain');
    await mkdir(plain);
    const logged = vi.spyOn(console, 'error');
    await noteTurnStarted({ cwd: plain, workspace: null }, CONVERSATION, null);
    expect(logged).not.toHaveBeenCalled();
    expect(await repoInfo(plain)).toBeNull();
    logged.mockRestore();
  });
});

describe('HEAD moved from outside during a turn', () => {
  // 2026-12-10 (工單 cdded14f53c0): the host's auto deploy fast-forwarded the
  // checkout mid-turn (`git merge --ff-only <sha>`), and a turn that only
  // answered "hi" said 這一輪改了 5 個檔案. What HEAD took in from elsewhere
  // (a pull, a fast-forward to fetched commits, a reset, a rebase onto them)
  // is not the turn's; commits the turn wrote are.

  /** A checkout with an `origin` clone to land commits in from elsewhere. */
  async function withOrigin(name: string): Promise<{ top: string; push: (file: string, text: string) => string }> {
    const top = await repo(name);
    const origin = path.join(dir, `${name}-origin`);
    git(dir, 'clone', '-q', top, origin);
    git(top, 'remote', 'add', 'origin', origin);
    git(top, 'fetch', '-q', 'origin');
    const push = (file: string, text: string) => {
      execFileSync('sh', ['-c', `printf '%s' "$1" > "$2"`, 'sh', text, file], { cwd: origin });
      git(origin, 'add', file);
      git(origin, 'commit', '-q', '-m', `upstream ${file}`);
      git(top, 'fetch', '-q', 'origin');
      return git(origin, 'rev-parse', 'HEAD');
    };
    return { top, push };
  }

  const counts = (scopes: Awaited<ReturnType<typeof readChangeScopes>>) => scopes.turns.map((turn) => [turn.turn, turn.files]);

  it('the host\'s fast-forward between two turns and during the open one counts for neither', async () => {
    const { top, push } = await withOrigin('deployed');
    const info = (await repoInfo(top))!;
    await recordTurnSnapshot(top, CONVERSATION, null);
    // What a deploy's fast-forward does (host-deploy's, now deploy-reports'): merge the fetched main's commit, fast-forward only.
    git(top, 'merge', '--ff-only', '-q', push('b.txt', 'b\n'));
    await recordTurnSnapshot(top, CONVERSATION, null);
    git(top, 'pull', '-q', '--ff-only', 'origin', 'main');
    push('c.txt', 'c\n');
    git(top, 'pull', '-q', '--ff-only', 'origin', 'main');
    const scopes = await readChangeScopes(top, info, top, CONVERSATION);
    expect(counts(scopes)).toEqual([[1, 0], [2, 0]]);
    expect(scopes.conversation?.files).toBe(0);
  });

  it('a commit the turn makes still counts', async () => {
    const { top, push } = await withOrigin('own-commit');
    const info = (await repoInfo(top))!;
    await recordTurnSnapshot(top, CONVERSATION, null);
    await writeFile(path.join(top, 'a.txt'), 'one\nTWO\n');
    git(top, 'commit', '-q', '-am', 'mine');
    await recordTurnSnapshot(top, CONVERSATION, null);
    // Then the next turn: another own commit, and a deploy on top of it is merged in.
    await writeFile(path.join(top, 'mine.txt'), 'm\n');
    git(top, 'add', 'mine.txt');
    git(top, 'commit', '-q', '-m', 'mine 2');
    git(top, 'merge', '-q', '--no-edit', push('b.txt', 'b\n'));
    const scopes = await readChangeScopes(top, info, top, CONVERSATION);
    expect(counts(scopes)).toEqual([[1, 1], [2, 1]]);
    const open = scopes.turns[1]!;
    expect(await files(top, open.base, open.head)).toEqual([['mine.txt', 'added', 1, 0]]);
    expect(await files(top, scopes.conversation!.base, scopes.conversation!.head)).toEqual([
      ['a.txt', 'modified', 1, 1],
      ['mine.txt', 'added', 1, 0],
    ]);
  });

  it('an edit not committed yet, then a pull: only the edit', async () => {
    const { top, push } = await withOrigin('edit-and-pull');
    const info = (await repoInfo(top))!;
    await recordTurnSnapshot(top, CONVERSATION, null);
    await writeFile(path.join(top, 'a.txt'), 'one\ntwo\nthree\n');
    push('b.txt', 'b\n');
    git(top, 'pull', '-q', '--ff-only', 'origin', 'main');
    const scopes = await readChangeScopes(top, info, top, CONVERSATION);
    const [turn] = scopes.turns;
    expect(await files(top, turn!.base, turn!.head)).toEqual([['a.txt', 'modified', 1, 0]]);
    expect(turn).toMatchObject({ files: 1, additions: 1, deletions: 0 });
  });

  it('in a worktree: its own commit counts, rebasing it onto fetched commits brings none of theirs', async () => {
    const { top: main, push } = await withOrigin('rebased');
    const top = path.join(dir, 'rebased-ticket');
    git(main, 'worktree', 'add', '-q', '-b', 'ticket/x', top);
    const info = (await repoInfo(top))!;
    await recordTurnSnapshot(top, CONVERSATION, null);
    await writeFile(path.join(top, 'mine.txt'), 'm\n');
    git(top, 'add', 'mine.txt');
    git(top, 'commit', '-q', '-m', 'mine');
    push('b.txt', 'b\n');
    git(top, 'rebase', '-q', 'origin/main');
    const scopes = await readChangeScopes(top, info, top, CONVERSATION);
    const [turn] = scopes.turns;
    expect(await files(top, turn!.base, turn!.head)).toEqual([['mine.txt', 'added', 1, 0]]);
  });

  it('a move that won\'t merge onto the turn\'s start: the files it changed are taken out, not all of it counted; logged once (Q-T1352)', async () => {
    const { top, push } = await withOrigin('conflicted');
    const info = (await repoInfo(top))!;
    // The turn starts with an edit not committed, on the line upstream changes too.
    await writeFile(path.join(top, 'a.txt'), 'one\nMINE\n');
    await recordTurnSnapshot(top, CONVERSATION, null);
    push('c.txt', 'c\n');
    push('a.txt', 'one\nUP\n');
    // From elsewhere: a hard reset onto the fetched main (it throws the edit away).
    git(top, 'reset', '-q', '--hard', 'origin/main');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const scopes = await readChangeScopes(top, info, top, CONVERSATION);
      const [turn] = scopes.turns;
      expect(await files(top, turn!.base, turn!.head)).toEqual([]);
      await readChangeScopes(top, info, top, CONVERSATION);
      await writeFile(path.join(top, 'later.txt'), 'l\n');
      const again = await readChangeScopes(top, info, top, CONVERSATION);
      expect(await files(top, again.turns[0]!.base, again.turns[0]!.head)).toEqual([['later.txt', 'added', 1, 0]]);
      expect(logged.mock.calls.filter(([line]) => String(line).includes('turn_outside_move_conflict'))).toHaveLength(1);
    } finally {
      logged.mockRestore();
    }
  });
});
