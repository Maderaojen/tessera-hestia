import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../src/auth/index.js';
import { createApp } from '../../src/server.js';
import type { Project } from '../../src/project-store/index.js';
import type { Spawned } from '../../src/spawn/roots.js';
import type { ManagedSession } from '../../src/records/types.js';

// The history's delegations and branch lines, two commits compared, a
// range's diff and the history of only some branches (contract/repo.ts
// RepoBranchLine, RepoCompare), against real repos in a temp folder with
// the spawn records stood in for.

vi.mock('../../src/registry/index.js', () => ({
  getSession: vi.fn(),
  getSessionRecord: vi.fn(),
  listSessions: vi.fn(async () => []),
  reconcile: vi.fn(async () => {}),
}));
const registry = await import('../../src/registry/index.js');

const store = vi.hoisted(() => ({
  project: null as Project | null,
  spawned: [] as unknown[],
}));
vi.mock('../../src/project-store/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/project-store/index.js')>();
  return { ...actual, getProject: vi.fn(async (id: string) => (store.project?.id === id ? store.project : undefined)) };
});
vi.mock('../../src/spawn/roots.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/spawn/roots.js')>();
  const listed = async () => store.spawned as Spawned[];
  return {
    ...actual,
    spawned: vi.fn(listed),
    spawnRoots: vi.fn(async () => (await listed()).filter((entry) => !entry.removed).map((entry) => ({ path: entry.workspace.path, kind: entry.kind, id: entry.id, title: entry.title, branch: entry.workspace.branch }))),
  };
});

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test User', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test User', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};
const TOOL_TOKEN = 'tool-token-for-tests';

function run(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' });
}

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

let base: string;
let work: string;
let tree: string; // the branch line's worktree
let other: string; // another repo
let cut: string; // where both lines were cut
let lineTip: string;
let delegateTip: string;
let login: string;

const api = (url: string) => request(createApp()).get(url).set('Authorization', login);
const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

function line(overrides: Omit<Partial<Spawned>, 'workspace'> & { workspace?: Partial<Spawned['workspace']> } = {}): Spawned {
  const { workspace, ...rest } = overrides;
  return {
    kind: 'fork', id: 'f1', title: 'Try the parser', removed: false, status: 'running', ended: false,
    sessionId: 's-line', sessionIds: ['s-line', 's-main'],
    ...rest,
    workspace: { isolation: 'worktree', repoRoot: work, path: tree, worktree: tree, branch: 'line', baseCommit: cut, ...workspace },
  };
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-branch-lines-')));
  work = path.join(base, 'work');
  tree = path.join(base, 'tree');
  other = path.join(base, 'other');

  run(base, 'init', work);
  write(path.join(work, 'src/app.ts'), 'a\n');
  write(path.join(work, 'README.md'), 'readme\n');
  run(work, 'add', '.');
  run(work, 'commit', '-m', 'first');
  cut = run(work, 'rev-parse', 'HEAD').trim();

  // The branch line: two commits of its own, two files.
  run(work, 'worktree', 'add', '-b', 'line', tree);
  write(path.join(tree, 'src/app.ts'), 'a\nb\n');
  run(tree, 'commit', '-am', 'line one');
  write(path.join(tree, 'src/parse.ts'), 'p\n');
  run(tree, 'add', '.');
  run(tree, 'commit', '-m', 'line two');
  lineTip = run(tree, 'rev-parse', 'HEAD').trim();

  // The delegation: one commit, merged into main, its worktree gone.
  run(work, 'branch', 'delegate/docs', cut);
  run(work, 'checkout', '-q', 'delegate/docs');
  write(path.join(work, 'README.md'), 'readme\nmore\n');
  run(work, 'commit', '-am', 'docs');
  delegateTip = run(work, 'rev-parse', 'HEAD').trim();
  run(work, 'checkout', '-q', 'main');
  run(work, 'merge', '-q', '--no-ff', '-m', 'merge docs', 'delegate/docs');

  // Main moves on: not the line's work.
  write(path.join(work, 'main.txt'), 'm\n');
  run(work, 'add', '.');
  run(work, 'commit', '-m', 'main moves on');

  run(base, 'init', other);
  write(path.join(other, 'x.txt'), 'x\n');
  run(other, 'add', '.');
  run(other, 'commit', '-m', 'other');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  login = `Bearer ${auth.issueSessionToken()}`;
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  store.project = {
    id: 'p1', name: 'proj', createdAt: '2026-10-01T00:00:00.000Z', deletedAt: null,
    root: work, links: [], nextSessionNumber: 1,
  };
  store.spawned = [
    line(),
    line({ kind: 'delegation', id: 'd1', title: 'Write the docs', removed: true, status: 'accepted', ended: true, sessionId: 's-docs', sessionIds: ['s-docs', 's-main'], workspace: { path: path.join(base, 'gone'), worktree: path.join(base, 'gone'), branch: 'delegate/docs' } }),
    // Cleaned up after merging: its branch deleted.
    line({ id: 'f2', title: 'Old idea', removed: true, status: 'closed', ended: true, sessionId: 's-old', sessionIds: ['s-old', 's-main'], workspace: { path: path.join(base, 'old'), worktree: path.join(base, 'old'), branch: 'old-idea' } }),
    // Another project's, and one on another repo: not this overview's.
    line({ id: 'f3', sessionId: 's-elsewhere', sessionIds: ['s-elsewhere'] }),
    line({ id: 'f4', sessionId: 's-other-repo', sessionIds: ['s-other-repo'], workspace: { repoRoot: other, path: other, worktree: null, branch: 'main' } }),
  ];
  vi.mocked(registry.getSessionRecord).mockImplementation(async (id: string) => {
    const project = id === 's-elsewhere' ? 'p2' : 'p1';
    const provider = id === 's-line' ? 'codex' : id === 's-docs' ? 'claude' : null;
    const runtimeId = id === 's-line' ? 'codex-cli' : id === 's-docs' ? 'claude-code' : null;
    return { id, projectId: project, cwd: work, provider, runtimeId } as ManagedSession;
  });
});

describe('GET /api/projects/:id/repo/branch-lines', () => {
  it('lists the project\'s lines on this repo, going first, with their own work only', async () => {
    const res = await api(`/api/projects/p1/repo/branch-lines?${q({ root: work })}`);
    expect(res.status).toBe(200);
    expect(res.body.defaultBranch).toBe('main');
    expect(res.body.truncated).toBe(false);
    expect(res.body.lines.map((entry: { id: string }) => entry.id)).toEqual(['f1', 'd1', 'f2']);
    const [going, docs, old] = res.body.lines;
    expect(going).toMatchObject({
      kind: 'fork', title: 'Try the parser', ended: false, sessionId: 's-line', originSessionId: 's-main',
      provider: 'codex', runtimeId: 'codex-cli', branch: 'line', tip: lineTip, base: cut,
      ahead: 2, filesChanged: 2, additions: 2, deletions: 0, merged: false,
      worktree: { path: tree, exists: true, root: tree, changedCount: 0, cleanupBlocked: null },
    });
    // Merged: its work since it was cut, not nothing.
    expect(docs).toMatchObject({ kind: 'delegation', provider: 'claude', tip: delegateTip, base: cut, ahead: 1, filesChanged: 1, merged: true, worktree: null });
    expect(old).toMatchObject({ tip: null, base: null, ahead: null, merged: null, worktree: null });
  });

  it('needs a login and one of the project\'s paths', async () => {
    const tool = await request(createApp()).get(`/api/projects/p1/repo/branch-lines?${q({ root: work })}`).set('X-Hestia-Token', TOOL_TOKEN);
    expect(tool.status).toBe(403);
    expect((await api(`/api/projects/p1/repo/branch-lines?${q({ root: base })}`)).status).toBe(400);
  });
});

describe('GET /api/projects/:id/repo/compare', () => {
  it('what a line changed since it met the other, or tip against tip', async () => {
    const since = await api(`/api/projects/p1/repo/compare?${q({ root: work, base: delegateTip, head: lineTip })}`);
    expect(since.status).toBe(200);
    expect(since.body).toMatchObject({ base: delegateTip, head: lineTip, range: 'merge-base', mergeBase: cut, truncated: false });
    expect(since.body.files.map((file: { path: string }) => file.path)).toEqual(['src/app.ts', 'src/parse.ts']);

    const direct = await api(`/api/projects/p1/repo/compare?${q({ root: work, base: delegateTip, head: lineTip, range: 'direct' })}`);
    expect(direct.body.mergeBase).toBeNull();
    expect(direct.body.files.map((file: { path: string }) => file.path)).toEqual(['README.md', 'src/app.ts', 'src/parse.ts']);
  });

  it('takes only commit shas, and only ones there are', async () => {
    expect((await api(`/api/projects/p1/repo/compare?${q({ root: work, base: 'main', head: lineTip })}`)).status).toBe(400);
    expect((await api(`/api/projects/p1/repo/compare?${q({ root: work, base: '--output=x', head: lineTip })}`)).status).toBe(400);
    const missing = await api(`/api/projects/p1/repo/compare?${q({ root: work, base: 'deadbeef', head: lineTip })}`);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('commit_not_found');
  });
});

describe('GET /api/projects/:id/repo/diff mode=range', () => {
  it('a file between two commits, from where they met or directly', async () => {
    const since = await api(`/api/projects/p1/repo/diff?${q({ root: work, path: 'README.md', mode: 'range', base: lineTip, head: delegateTip })}`);
    expect(since.status).toBe(200);
    expect(since.body.mode).toBe('range');
    expect(since.body.hunks[0].lines.filter((entry: { kind: string }) => entry.kind === 'add').map((entry: { text: string }) => entry.text)).toEqual(['more']);
    // Tip against tip: the line never had the docs' change, so README differs both ways round.
    const direct = await api(`/api/projects/p1/repo/diff?${q({ root: work, path: 'src/parse.ts', mode: 'range', base: delegateTip, head: lineTip, range: 'direct' })}`);
    expect(direct.body.status).toBe('added');
  });

  it('needs both commits', async () => {
    expect((await api(`/api/projects/p1/repo/diff?${q({ root: work, path: 'README.md', mode: 'range', base: lineTip })}`)).status).toBe(400);
  });
});

describe('GET /api/projects/:id/repo/log branches=', () => {
  it('walks only the named local branches, leaving out names that aren\'t one', async () => {
    const res = await api(`/api/projects/p1/repo/log?${q({ root: work, branches: 'line,nope,--all' })}`);
    expect(res.status).toBe(200);
    expect(res.body.refs.branches.map((branch: { name: string }) => branch.name)).toEqual(['line']);
    expect(res.body.commits.map((commit: { subject: string }) => commit.subject)).toEqual(['line two', 'line one', 'first']);
  });

  it('nothing for no branch at all', async () => {
    const res = await api(`/api/projects/p1/repo/log?${q({ root: work, branches: 'nope' })}`);
    expect(res.body.commits).toEqual([]);
    expect(res.body.refs.branches).toEqual([]);
  });

  it('a cursor is for the branches it was handed out with', async () => {
    const first = await api(`/api/projects/p1/repo/log?${q({ root: work, branches: 'line', limit: '1' })}`);
    const cursor = first.body.nextCursor as string;
    expect((await api(`/api/projects/p1/repo/log?${q({ root: work, branches: 'line', limit: '1', cursor })}`)).body.commits).toHaveLength(1);
    expect((await api(`/api/projects/p1/repo/log?${q({ root: work, limit: '1', cursor })}`)).status).toBe(400);
  });
});
