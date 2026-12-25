import { describe, expect, it, vi } from 'vitest';
import { INFO_BUDGET_MS, createFolderMarker, type FolderMarksDeps, type InfoReaders } from '../../src/files/folder-marks.js';
import { worktreeOfGitFile } from '../../src/files/repo-facts.js';

// files/folder-marks.ts: the marks on a listing's folders and one folder's
// info, with a fake disk, projects and sessions (no repo, no registry).

function fakeDeps(over: Partial<FolderMarksDeps> = {}): FolderMarksDeps & { gitCalls: string[] } {
  const gitCalls: string[] = [];
  const git: Record<string, 'dir' | 'file'> = { '/w/app': 'dir', '/w/app-ticket': 'file', '/w/vendor/sub': 'file', '/Users/me/Documents/repo': 'dir' };
  const gitFiles: Record<string, string> = {
    '/w/app-ticket': 'gitdir: /w/app/.git/worktrees/app-ticket\n',
    '/w/vendor/sub': 'gitdir: ../../app/.git/modules/sub\n',
  };
  const heads: Record<string, string> = {
    '/w/app/.git': 'ref: refs/heads/feature/ime\n',
    '/w/app/.git/worktrees/app-ticket': '0123456789abcdef0123456789abcdef01234567\n',
  };
  const subfolders: Record<string, string[]> = { '/w': ['/w/app', '/w/app-ticket', '/w/plain', '/w/empty'], '/x': ['/x/one'] };
  return {
    gitCalls,
    projectRoots: async () => new Map([['/w/app', 'p1'], ['/w/app-ticket', 'p1']]),
    sessions: async () => [
      { id: 's1', cwd: '/w/app', lastAt: '2026-11-10T00:00:00.000Z', name: 'app #1' },
      { id: 's2', cwd: '/w/app/', lastAt: '2026-11-16T00:00:00.000Z', name: 'Fix the login' },
      { id: 's3', cwd: '/link/plain', lastAt: '2026-11-01T00:00:00.000Z', name: 'plain #1' },
    ],
    gitEntry: async (folder) => { gitCalls.push(folder); return git[folder] ?? null; },
    readGitFile: async (folder) => gitFiles[folder] ?? '',
    readHead: async (gitDir) => heads[gitDir] ?? '',
    subfolders: async (folder) => subfolders[folder] ?? null,
    realpath: async (target) => (target === '/link' ? '/w' : target.startsWith('/link/') ? target.replace('/link/', '/w/') : target.replace(/\/+$/, '') || '/'),
    guardedFolderOf: (target) => (target.startsWith('/Users/me/Documents') ? '/Users/me/Documents' : null),
    now: () => 0,
    ...over,
  };
}

describe('folder marks on a listing', () => {
  it('marks a repo, a worktree (with its main checkout), a project folder and the sessions started there', async () => {
    const marker = createFolderMarker(fakeDeps());
    const marks = await marker.marks('/w', ['/w/app', '/w/app-ticket', '/w/plain', '/w/empty']);
    expect(marks.get('/w/app')).toEqual({ repo: { branch: 'feature/ime' }, project: { id: 'p1' }, sessions: { count: 2, lastAt: '2026-11-16T00:00:00.000Z' } });
    // A worktree's HEAD is in the git dir its .git file names; detached: the commit's first 7.
    expect(marks.get('/w/app-ticket')).toEqual({ repo: { worktreeOf: '/w/app', branch: '0123456' }, project: { id: 'p1' } });
    // A session started through a symlink to the folder counts for it.
    expect(marks.get('/w/plain')).toEqual({ sessions: { count: 1, lastAt: '2026-11-01T00:00:00.000Z' } });
    // Nothing to say: left out.
    expect(marks.has('/w/empty')).toBe(false);
  });

  it('a submodule\'s .git file is a repo, not a worktree', async () => {
    const marks = await createFolderMarker(fakeDeps()).marks('/w/vendor', ['/w/vendor/sub']);
    expect(marks.get('/w/vendor/sub')).toEqual({ repo: {} });
  });

  it('looks folders up by the listed folder\'s realpath (a listing reached through a symlink)', async () => {
    const marks = await createFolderMarker(fakeDeps()).marks('/link', ['/link/app']);
    expect(marks.get('/link/app')).toMatchObject({ project: { id: 'p1' }, sessions: { count: 2 } });
  });

  it('never looks inside a folder the system guards from a listing outside it', async () => {
    const deps = fakeDeps();
    await createFolderMarker(deps).marks('/Users/me', ['/Users/me/Documents']);
    expect(deps.gitCalls).not.toContain('/Users/me/Documents');
    // Listed from inside it (already answered): looked at.
    const inside = await createFolderMarker(deps).marks('/Users/me/Documents', ['/Users/me/Documents/repo']);
    expect(inside.get('/Users/me/Documents/repo')).toEqual({ repo: {} });
  });

  it('keeps the listing going when the projects or sessions can\'t be read', async () => {
    const marker = createFolderMarker(fakeDeps({ projectRoots: async () => { throw new Error('store'); }, sessions: async () => { throw new Error('registry'); } }));
    const marks = await marker.marks('/w', ['/w/app']);
    expect(marks.get('/w/app')).toEqual({ repo: { branch: 'feature/ime' } });
  });

  it('a folder inside a repo says the repo\'s top; one in no repo, how many repos it holds', async () => {
    const marker = createFolderMarker(fakeDeps());
    const inside = await marker.marks('/w/app', ['/w/app/src']);
    expect(inside.get('/w/app/src')).toEqual({ repoTop: '/w/app' });
    const outside = await marker.marks('/', ['/w', '/x']);
    // /w holds /w/app and /w/app-ticket; /x holds none (not said).
    expect(outside.get('/w')).toEqual({ childRepos: 2 });
    expect(outside.has('/x')).toBe(false);
  });

  it('reads the projects\' roots once while they are fresh', async () => {
    let reads = 0;
    let now = 0;
    const marker = createFolderMarker(fakeDeps({ projectRoots: async () => { reads += 1; return new Map(); }, now: () => now }));
    await marker.marks('/w', ['/w/app']);
    await marker.marks('/w', ['/w/app']);
    expect(reads).toBe(1);
    now = 60_000;
    await marker.marks('/w', ['/w/app']);
    expect(reads).toBe(2);
  });
});

describe('one folder\'s info', () => {
  const readers = (over: Partial<InfoReaders> = {}): InfoReaders => ({
    repoInfo: async (folder) => (folder.startsWith('/w/app') ? { toplevel: folder.startsWith('/w/app-ticket') ? '/w/app-ticket' : '/w/app' } : null),
    currentBranch: async (folder) => (folder === '/w/app' ? 'main' : 'ticket/1'),
    changedCount: async () => 3,
    listWorktrees: async () => [
      { path: '/w/app', branch: 'main', bare: false, prunable: false },
      { path: '/w/app-ticket', branch: 'ticket/1', bare: false, prunable: false },
      { path: '/w/gone', branch: 'old', bare: false, prunable: true },
    ],
    ...over,
  });

  it('says the branch, the changes, the worktrees, the project and the latest session', async () => {
    const info = await createFolderMarker(fakeDeps()).info('/w/app', readers());
    expect(info).toEqual({
      path: '/w/app',
      repo: { top: '/w/app', branch: 'main', changes: 3, worktreeOf: null, worktrees: [{ path: '/w/app', branch: 'main', current: true }, { path: '/w/app-ticket', branch: 'ticket/1', current: false }] },
      project: { id: 'p1' },
      sessions: { count: 2, lastAt: '2026-11-16T00:00:00.000Z', latest: { id: 's2', name: 'Fix the login' } },
    });
  });

  it('a worktree names its main checkout', async () => {
    const info = await createFolderMarker(fakeDeps()).info('/w/app-ticket', readers());
    expect(info.repo).toMatchObject({ top: '/w/app-ticket', branch: 'ticket/1', worktreeOf: '/w/app' });
    expect(info.repo?.worktrees.find((entry) => entry.current)?.path).toBe('/w/app-ticket');
  });

  it('a folder outside any repo has no repo; changes that can\'t be read are null', async () => {
    expect((await createFolderMarker(fakeDeps()).info('/w/plain', readers())).repo).toBeNull();
    const info = await createFolderMarker(fakeDeps()).info('/w/app', readers({ changedCount: async () => { throw new Error('git'); } }));
    expect(info.repo?.changes).toBeNull();
  });

  it('git that takes longer than INFO_BUDGET_MS: what was found by then, the rest unknown — never a picker waiting on it', async () => {
    // 2026-12-12 (Q-T1181「資料夾很多或很大時，畫面照樣能操作，慢的資訊晚一點出現就好」).
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => {});
      const slow = createFolderMarker(fakeDeps()).info('/w/app', readers({ changedCount: never, listWorktrees: never }));
      await vi.advanceTimersByTimeAsync(INFO_BUDGET_MS);
      expect(await slow).toEqual({
        path: '/w/app',
        repo: { top: '/w/app', branch: 'main', changes: null, worktreeOf: null, worktrees: [] },
        project: { id: 'p1' },
        sessions: { count: 2, lastAt: '2026-11-16T00:00:00.000Z', latest: { id: 's2', name: 'Fix the login' } },
      });
      // Not even where the repo is in time: no repo said, the project and sessions still.
      const lost = createFolderMarker(fakeDeps()).info('/w/app', readers({ repoInfo: never }));
      await vi.advanceTimersByTimeAsync(INFO_BUDGET_MS);
      expect(await lost).toMatchObject({ repo: null, project: { id: 'p1' } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('worktreeOfGitFile', () => {
  it('reads the main checkout from a worktree\'s gitdir, relative or absolute', () => {
    expect(worktreeOfGitFile('gitdir: /r/app/.git/worktrees/x\n', '/r/app-x')).toBe('/r/app');
    expect(worktreeOfGitFile('gitdir: ../app/.git/worktrees/x', '/r/app-x')).toBe('/r/app');
    expect(worktreeOfGitFile('gitdir: /r/app/.git/modules/sub', '/r/app/sub')).toBeNull();
    expect(worktreeOfGitFile('nothing', '/r')).toBeNull();
  });
});
