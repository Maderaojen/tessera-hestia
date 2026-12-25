import { mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import { relocatePath } from '../../src/contract/folderMove.js';
import { createFolderShortcuts, type PinsFile } from '../../src/files/folder-shortcuts.js';
import { relocateWorktrees } from '../../src/git/worktree-relocate.js';
import { git } from '../support/git-repo.js';

// The core's owners of remembered paths:
// each puts its own records' paths where the move says, and only counts
// when planning.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));

let stateDir: string;
beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-owners-'));
  process.env.HESTIA_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const map = (p: string) => relocatePath(p, '/w/old', '/w/new');

describe('projects', () => {
  it('moves the paths in the folder, keeping a path already there once', async () => {
    const store = await import('../../src/project-store/index.js');
    const app = await store.createProject('app');
    await store.addProjectPath(app.id, '/w/old');
    await store.addProjectPath(app.id, '/w/old/api');
    await store.addProjectPath(app.id, '/w/new');
    await store.addProjectPath(app.id, '/w/other');

    expect(await store.relocateProjectPaths(map, false)).toBe(2);
    const before = (await store.getProject(app.id))!;
    expect([before.root, before.links.map((link) => link.path)]).toEqual(['/w/old', ['/w/old/api', '/w/new', '/w/other']]);

    expect(await store.relocateProjectPaths(map, true)).toBe(2);
    // The root moved onto a related folder it already had: kept once, as the root.
    const after = (await store.getProject(app.id))!;
    expect([after.root, after.links.map((link) => link.path)]).toEqual(['/w/new', ['/w/new/api', '/w/other']]);
  });
});

describe('sessions', () => {
  it('moves every record\'s cwd and checkout, ended and trashed ones too, in one write', async () => {
    const registry = await import('../../src/registry/index.js');
    const live = await registry.createSession('/w/old/api', 'p1');
    await registry.updateSession(live.id, { workspace: { root: '/w/old', branch: 'main', linkedWorktree: false, defaultBranch: true, projectRoot: '/w/old' } });
    const trashed = await registry.createSession('/w/old', 'p1');
    await registry.trashSession(trashed.id);
    const other = await registry.createSession('/w/other', 'p1');

    expect(await registry.relocateSessionPaths(map, false)).toBe(2);
    expect((await registry.getSession(live.id))!.cwd).toBe('/w/old/api');

    expect(await registry.relocateSessionPaths(map, true)).toBe(2);
    const moved = (await registry.getSession(live.id))!;
    expect(moved.cwd).toBe('/w/new/api');
    expect(moved.workspace).toMatchObject({ root: '/w/new', projectRoot: '/w/new' });
    // Where it was is kept: a CLI's transcript may still name it (Codex's session_meta).
    expect(moved.priorCwds).toEqual(['/w/old/api']);
    expect((await registry.getSessionRecord(trashed.id))!.cwd).toBe('/w/new');
    expect((await registry.getSession(other.id))!.priorCwds).toBeUndefined();
    expect((await registry.getSession(other.id))!.cwd).toBe('/w/other');
    const onDisk = JSON.parse(await readFile(path.join(stateDir, 'registry.json'), 'utf8')) as { cwd: string }[];
    expect(onDisk.map((session) => session.cwd).sort()).toEqual(['/w/new', '/w/new/api', '/w/other']);
  });
});

describe('folder pins', () => {
  it('moves the pins in the folder, one pinned at the new place kept once', async () => {
    let value: PinsFile = { version: 1, pins: ['/w/old', '/w/new', '/w/old/docs', '/w/other'] };
    const pins: JsonFileStore<PinsFile> = { load: async () => value, save: async (next) => { value = next; }, queued: () => 0, reset: () => {} };
    const service = createFolderShortcuts({ sessions: async () => [], pins, isFolder: async () => true, realpath: async (p) => p, marks: async () => new Map(), now: () => 0 });

    expect(await service.relocate(map, false)).toBe(2);
    expect(value.pins).toEqual(['/w/old', '/w/new', '/w/old/docs', '/w/other']);
    expect(await service.relocate(map, true)).toBe(2);
    expect(value.pins).toEqual(['/w/new', '/w/new/docs', '/w/other']);
  });
});

describe('git worktrees', () => {

  it('repairs the links of a moved repo and its worktrees, counting the worktrees', async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-git-move-')));
    try {
      const from = path.join(root, 'app');
      const to = path.join(root, 'game');
      await mkdir(from);
      git(from, 'init', '-q');
      git(from, 'commit', '-q', '--allow-empty', '-m', 'one');
      git(from, 'worktree', 'add', '-q', '-b', 'side', path.join(root, 'app-side'));
      const move = { mode: 'move' as const, from, to };
      const mapped = (p: string) => relocatePath(p, from, to);

      expect(await relocateWorktrees(mapped, false, move)).toBe(1);
      await rename(from, to);
      expect(await relocateWorktrees(mapped, true, move)).toBe(1);
      // The worktree finds its repo again, and the repo its worktree.
      expect(git(path.join(root, 'app-side'), 'rev-parse', '--git-common-dir')).toBe(path.join(to, '.git'));
      expect(git(to, 'worktree', 'list', '--porcelain')).not.toContain('prunable');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('repairs a moved linked worktree from inside it', async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-git-move-')));
    try {
      const repo = path.join(root, 'app');
      await mkdir(repo);
      git(repo, 'init', '-q');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'one');
      const from = path.join(root, 'app-side');
      const to = path.join(root, 'app-renamed');
      git(repo, 'worktree', 'add', '-q', '-b', 'side', from);
      await rename(from, to);

      expect(await relocateWorktrees((p) => relocatePath(p, from, to), true, { from, to })).toBe(1);
      expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${to}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('the core\'s owners', () => {
  it('are these, in this order (a new place that keeps paths registers here; docs/specs/folder-move.md §2)', async () => {
    const { corePathOwners } = await import('../../src/relocation/wiring.js');
    expect(corePathOwners().map((owner) => owner.id)).toEqual([
      'projects', 'sessions', 'folder-pins', 'branch-lines', 'delegations', 'git-worktrees', 'conversations:claude-code', 'memory:claude-code',
    ]);
  });
});
