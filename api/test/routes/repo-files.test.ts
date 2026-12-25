import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../src/auth/index.js';
import { createApp } from '../../src/server.js';
import type { Project } from '../../src/project-store/index.js';
import type { ManagedSession } from '../../src/records/types.js';
import { recordTurnSnapshot } from '../../src/turn-changes/snapshots.js';

// Quick open's file list and "the files this conversation touched"
// (contract/repo.ts RepoFileList, RepoTouchedFiles), against real repos in
// a temp folder; the transcripts' edits are process/touched.ts's, tested
// with the transcript parsers, and stood in for here.

vi.mock('../../src/registry/index.js', () => ({
  getSession: vi.fn(),
  getSessionRecord: vi.fn(),
  listSessions: vi.fn(async () => []),
  reconcile: vi.fn(async () => {}),
}));
const registry = await import('../../src/registry/index.js');

const store = vi.hoisted(() => ({
  project: null as Project | null,
  spawnRoots: [] as { path: string; kind: 'delegation' | 'fork'; id: string; title: string; branch: string | null }[],
  spawned: [] as unknown[],
  edits: { supported: true, missing: false, edits: [] as { file: string; at: string | null }[] },
}));
vi.mock('../../src/project-store/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/project-store/index.js')>();
  return { ...actual, getProject: vi.fn(async (id: string) => (store.project?.id === id ? store.project : undefined)) };
});
vi.mock('../../src/spawn/roots.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/spawn/roots.js')>();
  return { ...actual, spawnRoots: vi.fn(async () => store.spawnRoots), spawned: vi.fn(async () => store.spawned) };
});
vi.mock('../../src/process/touched.js', () => ({ transcriptEdits: vi.fn(async () => store.edits) }));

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
let tree: string; // a branch line's worktree of `work`
let plain: string;
let outside: string;
let baseSha: string;
let login: string;

const CONVERSATION = '11111111-2222-4333-8444-555555555555';

function session(id: string, projectId = 'p1'): ManagedSession {
  return { id, projectId, cwd: work } as ManagedSession;
}

const api = (url: string) => request(createApp()).get(url).set('Authorization', login);
const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-repo-files-')));
  work = path.join(base, 'work');
  tree = path.join(base, 'tree');
  plain = path.join(base, 'plain');
  outside = path.join(base, 'outside');
  mkdirSync(plain);
  write(path.join(plain, 'loose.txt'), 'x\n');
  write(path.join(outside, 'far.txt'), 'far\n');

  run(base, 'init', work);
  write(path.join(work, '.gitignore'), 'build/\n');
  write(path.join(work, 'README.md'), 'readme\n');
  write(path.join(work, 'src/app.ts'), 'a\n');
  write(path.join(work, '.env'), 'SECRET=1\n');
  run(work, 'add', '.');
  run(work, 'commit', '-m', 'first');
  baseSha = run(work, 'rev-parse', 'HEAD').trim();
  write(path.join(work, 'build/out.js'), 'ignored\n');
  write(path.join(work, 'src/new.ts'), 'untracked\n');
  symlinkSync(outside, path.join(work, 'escape'));

  // The branch line: one commit since it was cut, one change not committed,
  // one new file.
  run(work, 'worktree', 'add', '-b', 'line', tree);
  write(path.join(tree, 'src/app.ts'), 'b\n');
  run(tree, 'commit', '-am', 'line work');
  write(path.join(tree, 'README.md'), 'changed\n');
  write(path.join(tree, 'src/added.ts'), 'new\n');
  // Moving main on doesn't count against the line.
  write(path.join(work, 'main-only.txt'), 'm\n');
  run(work, 'add', 'main-only.txt');
  run(work, 'commit', '-m', 'main moves on');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  login = `Bearer ${auth.issueSessionToken()}`;
  auth.__setLocalToolTokenForTests(TOOL_TOKEN);
  store.project = {
    id: 'p1', name: 'proj', createdAt: '2026-10-01T00:00:00.000Z', deletedAt: null,
    root: work, links: [{ path: plain, addedAt: '2026-10-01T00:00:00.000Z' }], nextSessionNumber: 1,
  };
  store.spawnRoots = [{ path: tree, kind: 'fork', id: 'f1', title: 'line', branch: 'line' }];
  store.spawned = [];
  store.edits = { supported: true, missing: false, edits: [] };
  vi.mocked(registry.getSessionRecord).mockImplementation(async (id: string) => {
    if (id === 's-main' || id === 's-line') return session(id);
    if (id === 's-other') return session(id, 'p2');
    if (id === 's-conv') return { ...session(id), activeConversationId: CONVERSATION, conversations: [{ id: CONVERSATION }] } as ManagedSession;
    return undefined;
  });
});

describe('GET /api/projects/:id/repo/files', () => {
  it('lists tracked and untracked files, not ignored ones, marking secrets', async () => {
    const res = await api(`/api/projects/p1/repo/files?${q({ root: work })}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      isRepo: true,
      truncated: false,
      files: [
        { path: '.env', sensitive: true },
        { path: '.gitignore' },
        { path: 'README.md' },
        { path: 'escape' },
        { path: 'main-only.txt' },
        { path: 'src/app.ts' },
        { path: 'src/new.ts' },
      ],
    });
  });

  it('lists nothing outside a repo, and only for one of the project\'s paths, with a login', async () => {
    expect((await api(`/api/projects/p1/repo/files?${q({ root: plain })}`)).body).toEqual({ isRepo: false, files: [], truncated: false });
    expect((await api(`/api/projects/p1/repo/files?${q({ root: outside })}`)).status).toBe(400);
    const tool = await request(createApp()).get(`/api/projects/p1/repo/files?${q({ root: work })}`).set('X-Hestia-Token', TOOL_TOKEN);
    expect(tool.status).toBe(403);
  });
});

describe('GET /api/projects/:id/repo/touched', () => {
  it('a branch line in its own worktree: what its branch changed and what isn\'t committed, from git', async () => {
    store.spawned = [{ kind: 'fork', id: 'f1', title: 'line', removed: false, status: 'running', ended: false, sessionId: 's-line', sessionIds: ['s-line'], workspace: { isolation: 'worktree', repoRoot: work, path: tree, worktree: tree, branch: 'line', baseCommit: baseSha } }];
    const res = await api(`/api/projects/p1/repo/touched?${q({ session: 's-line' })}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      source: 'git', missing: false, truncated: false,
      files: ['README.md', 'src/added.ts', 'src/app.ts'].map((file) => ({ root: tree, path: file, lastAt: null, count: 1 })),
    });
  });

  it('otherwise from the transcripts: under the project\'s roots, the latest first, counted, never a file the view won\'t open', async () => {
    store.edits = {
      supported: true,
      missing: true,
      edits: [
        { file: path.join(work, 'src/app.ts'), at: '2026-10-25T01:00:00.000Z' },
        { file: path.join(work, 'README.md'), at: '2026-10-25T02:00:00.000Z' },
        { file: path.join(work, 'src/app.ts'), at: '2026-10-25T03:00:00.000Z' },
        // In the branch line's worktree: its own root, the deeper one.
        { file: path.join(tree, 'src/added.ts'), at: '2026-10-25T00:30:00.000Z' },
        // Left out: outside every root, a secret, through a link out of the root.
        { file: path.join(outside, 'far.txt'), at: '2026-10-25T04:00:00.000Z' },
        { file: path.join(work, '.env'), at: '2026-10-25T04:00:00.000Z' },
        { file: path.join(work, 'escape/far.txt'), at: '2026-10-25T04:00:00.000Z' },
      ],
    };
    const res = await api(`/api/projects/p1/repo/touched?${q({ session: 's-main' })}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      source: 'transcript', missing: true, truncated: false,
      files: [
        { root: work, path: 'src/app.ts', lastAt: '2026-10-25T03:00:00.000Z', count: 2 },
        { root: work, path: 'README.md', lastAt: '2026-10-25T02:00:00.000Z', count: 1 },
        { root: tree, path: 'src/added.ts', lastAt: '2026-10-25T00:30:00.000Z', count: 1 },
      ],
    });
  });

  it('says when no transcript can be read (Agy)', async () => {
    store.edits = { supported: false, missing: false, edits: [] };
    expect((await api(`/api/projects/p1/repo/touched?${q({ session: 's-main' })}`)).body).toEqual({ source: 'unsupported', files: [], missing: false, truncated: false });
  });

  it('only for a session of the project, with a login', async () => {
    expect((await api(`/api/projects/p1/repo/touched?${q({ session: 's-other' })}`)).status).toBe(404);
    expect((await api(`/api/projects/p1/repo/touched?${q({ session: 'nope' })}`)).status).toBe(404);
    expect((await api('/api/projects/p1/repo/touched')).status).toBe(400);
    const tool = await request(createApp()).get(`/api/projects/p1/repo/touched?${q({ session: 's-main' })}`).set('X-Hestia-Token', TOOL_TOKEN);
    expect(tool.status).toBe(403);
  });
});

describe('GET /api/projects/:id/repo/change-scopes', () => {
  it('a conversation\'s turns in this root, the whole conversation, and the branch against main', async () => {
    const turn = await recordTurnSnapshot(work, CONVERSATION, '2026-12-02T01:00:00.000Z');
    const res = await api(`/api/projects/p1/repo/change-scopes?${q({ root: work, session: 's-conv' })}`);
    expect(res.status).toBe(200);
    expect(res.body.conversationId).toBe(CONVERSATION);
    expect(res.body.turns).toEqual([expect.objectContaining({ turn: 1, base: turn!.sha, head: res.body.now, files: 0, messageAt: '2026-12-02T01:00:00.000Z' })]);
    expect(res.body.conversation).toMatchObject({ base: turn!.sha, head: res.body.now, sinceTurn: 1 });
    // main itself has no branch scope; the branch line's worktree has, and none of main's turns.
    expect(res.body.branch).toBeNull();
    const line = await api(`/api/projects/p1/repo/change-scopes?${q({ root: tree, session: 's-conv' })}`);
    expect(line.body.turns).toEqual([]);
    expect(line.body.branch).toMatchObject({ name: 'line', against: 'main', base: baseSha, files: 1 });
  });

  it('nothing for a folder that isn\'t a repo, a conversation not the session\'s, another project\'s session', async () => {
    expect((await api(`/api/projects/p1/repo/change-scopes?${q({ root: plain, session: 's-conv' })}`)).body.code).toBe('not_a_git_repo');
    expect((await api(`/api/projects/p1/repo/change-scopes?${q({ root: work, session: 's-conv', conversation: 'other' })}`)).status).toBe(404);
    expect((await api(`/api/projects/p1/repo/change-scopes?${q({ root: work, session: 's-other' })}`)).status).toBe(404);
    expect((await api(`/api/projects/p1/repo/change-scopes?${q({ root: work, session: 's-main' })}`)).status).toBe(404);
  });
});
