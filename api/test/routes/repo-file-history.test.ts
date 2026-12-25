import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import type { Project } from '../../src/project-store/index.js';
import type { RepoFileHistoryPage } from '../../src/contract/repo.js';
import { API_CAPABILITIES } from '../../src/contract/index.js';

// One file's history (the file card's 歷史), against a real repo in a
// temp folder: the commits that touched it, across a rename, a page at a
// time, inside a root that is a subfolder of the repo.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

const store = vi.hoisted(() => ({ project: null as Project | null }));
vi.mock('../../src/project-store/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/project-store/index.js')>();
  return { ...actual, getProject: vi.fn(async (id: string) => (store.project?.id === id ? store.project : undefined)) };
});

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test User', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test User', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

function run(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' });
}
function commitAll(cwd: string, message: string): string {
  run(cwd, 'add', '-A');
  run(cwd, 'commit', '-m', message);
  return run(cwd, 'rev-parse', 'HEAD').trim();
}

let base: string;
let repo: string;
let root: string; // web/, a subfolder of the repo
let auth: string;
const shas: Record<string, string> = {};

/**
 * The repo's history written in one `git fast-import` stream (one process
 * instead of three per commit: on a busy two-core host the setup's twenty
 * git runs took over 20 s), then checked out so the working tree matches.
 * Each commit's sha comes back through the marks file.
 */
const HISTORY: { key: string; subject: string; files?: Record<string, string>; rename?: [string, string] }[] = [
  { key: 'add', subject: 'add a', files: { 'web/a.ts': '1\n', 'web/other.ts': 'x\n' } },
  { key: 'other', subject: 'only other', files: { 'web/other.ts': 'y\n' } },
  { key: 'rename', subject: 'rename a to b', rename: ['web/a.ts', 'web/b.ts'] },
  { key: 'edit1', subject: 'edit b 1', files: { 'web/b.ts': '1\n1\n' } },
  { key: 'edit2', subject: 'edit b 2', files: { 'web/b.ts': '1\n1\n2\n' } },
  { key: 'edit3', subject: 'edit b 3', files: { 'web/b.ts': '1\n1\n2\n3\n' } },
];

function writeHistory(repo: string): void {
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const who = 'Test User <test@example.com>';
  const stream = HISTORY.map(({ subject, files = {}, rename }, index) => {
    const when = `${1_790_000_000 + index * 60} +0000`;
    return [
      `commit refs/heads/main\nmark :${index + 1}\nauthor ${who} ${when}\ncommitter ${who} ${when}\n${data(subject)}`,
      index > 0 ? `from :${index}\n` : '',
      rename ? `R ${rename[0]} ${rename[1]}\n` : '',
      ...Object.entries(files).map(([file, text]) => `M 100644 inline ${file}\n${data(text)}`),
    ].join('');
  }).join('');
  const marks = path.join(base, 'marks');
  execFileSync('git', ['fast-import', '--quiet', `--export-marks=${marks}`], { cwd: repo, env: ENV, input: stream });
  run(repo, 'checkout', '-q', '-f', 'main');
  for (const line of readFileSync(marks, 'utf8').trim().split('\n')) {
    const [mark = '', sha = ''] = line.split(' ');
    shas[HISTORY[Number(mark.slice(1)) - 1]!.key] = sha;
  }
}

beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'hestia-file-history-'));
  repo = path.join(base, 'repo');
  root = path.join(repo, 'web');
  run(base, 'init', '-q', repo);
  writeHistory(repo);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
  store.project = {
    id: 'p1', name: 'proj', createdAt: '2026-10-01T00:00:00.000Z', deletedAt: null,
    root: root, links: [], nextSessionNumber: 1,
  };
});

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
function history(params: Record<string, string>) {
  return request(createApp()).get(`/api/projects/p1/repo/file-history?${q({ root, ...params })}`).set('Authorization', auth);
}

describe('GET /api/projects/:id/repo/file-history', () => {
  it('is a capability the host says it has', () => {
    expect(API_CAPABILITIES).toContain('repo_file_history');
  });

  it('requires auth', async () => {
    const res = await request(createApp()).get(`/api/projects/p1/repo/file-history?${q({ root, path: 'b.ts' })}`);
    expect(res.status).toBe(401);
  });

  it('lists the commits that changed the file, newest first, across its rename, with where it was in each', async () => {
    const res = await history({ path: 'b.ts' });
    expect(res.status).toBe(200);
    const page = res.body as RepoFileHistoryPage;
    expect(page.commits.map((commit) => [commit.subject, commit.path])).toEqual([
      ['edit b 3', 'b.ts'], ['edit b 2', 'b.ts'], ['edit b 1', 'b.ts'], ['rename a to b', 'b.ts'], ['add a', 'a.ts'],
    ]);
    expect(page.commits[0]).toMatchObject({ sha: shas.edit3, authorName: 'Test User', authorEmail: 'test@example.com' });
    expect(page.commits.some((commit) => commit.sha === shas.other)).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it('pages, and starts again from the top when HEAD moved since the cursor', async () => {
    const first = (await history({ path: 'b.ts', limit: '2' })).body as RepoFileHistoryPage;
    expect(first.commits.map((commit) => commit.subject)).toEqual(['edit b 3', 'edit b 2']);
    const second = (await history({ path: 'b.ts', limit: '2', cursor: first.nextCursor! })).body as RepoFileHistoryPage;
    expect([second.commits.map((commit) => commit.subject), second.restarted]).toEqual([['edit b 1', 'rename a to b'], false]);
    appendFileSync(path.join(root, 'other.ts'), 'z\n');
    commitAll(repo, 'moves HEAD');
    const again = (await history({ path: 'b.ts', limit: '2', cursor: second.nextCursor! })).body as RepoFileHistoryPage;
    expect([again.commits.map((commit) => commit.subject), again.restarted]).toEqual([['edit b 3', 'edit b 2'], true]);
  });

  it('refuses a path outside the root and a cursor it didn\'t hand out', async () => {
    expect((await history({ path: '../outside.ts' })).status).toBe(403);
    expect((await history({ path: 'b.ts', cursor: 'nonsense' })).status).toBe(400);
  });
});
