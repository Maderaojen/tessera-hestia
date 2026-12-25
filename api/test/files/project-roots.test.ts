import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The project's readable roots (ADR 0061): its paths, its spawns' worktrees,
// and every other worktree of its repos at the same subfolder, wherever the
// tool that made it put it.

let dir: string;
let repo: string;
let projects: typeof import('../../src/project-store/index.js');
let roots: typeof import('../../src/files/project-roots.js');
let repoPaths: typeof import('../../src/files/repo-paths.js');

const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });

beforeEach(async () => {
  vi.resetModules();
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-project-roots-')));
  process.env.HESTIA_STATE_DIR = path.join(dir, 'state');
  projects = await import('../../src/project-store/index.js');
  roots = await import('../../src/files/project-roots.js');
  repoPaths = await import('../../src/files/repo-paths.js');
  const { provideSpawnedRecords } = await import('../../src/spawn/records.js');
  provideSpawnedRecords({ delegations: async () => [], forks: async () => [] });

  repo = path.join(dir, 'repo');
  run(dir, 'init', '-q', '-b', 'main', repo);
  await mkdir(path.join(repo, 'web'));
  await writeFile(path.join(repo, 'web', 'a.txt'), '1');
  run(repo, 'add', '.');
  run(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  // Claude Code's, inside the repo; Codex's, beside it.
  run(repo, 'worktree', 'add', '-q', '-b', 'claude-x', path.join(repo, '.claude', 'worktrees', 'x'));
  run(repo, 'worktree', 'add', '-q', '-b', 'codex-y', path.join(dir, 'repo-codex-y'));
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(dir, { recursive: true, force: true });
});

describe('projectRoots', () => {
  // Q-T1003: asked for every session every few seconds; git runs only once
  // something it reads them from changed, and a change shows at once.
  it('asked again: no git while the repo\'s worktrees are as they were; one added, switched or committed to shows at once', async () => {
    const project = await projects.createProject('p');
    await projects.addProjectPath(project.id, repo);
    const codex = path.join(dir, 'repo-codex-y');
    const tipOf = (listed: Awaited<ReturnType<typeof roots.projectRoots>>) => listed.find((entry) => entry.path === codex)?.worktree;
    await roots.projectRoots(project.id, 0);
    let spawned = 0;
    const count = () => { spawned += 1; };
    subscribe('child_process', count);
    try {
      await roots.projectRoots(project.id, 60_000);
      expect(spawned).toBe(0);
    } finally {
      unsubscribe('child_process', count);
    }
    run(codex, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'more');
    expect(tipOf(await roots.projectRoots(project.id, 60_001))?.head).toBe(run(codex, 'rev-parse', 'HEAD').toString().trim());
    run(codex, 'checkout', '-q', '-b', 'codex-z');
    expect(tipOf(await roots.projectRoots(project.id, 60_002))?.branch).toBe('codex-z');
    run(repo, 'worktree', 'add', '-q', '-b', 'later', path.join(dir, 'repo-later'));
    expect((await roots.projectRoots(project.id, 60_003)).map((entry) => entry.path)).toContain(path.join(dir, 'repo-later'));
  });

  it('the path first, then every other worktree of its repo, wherever it was made', async () => {
    const project = await projects.createProject('p');
    await projects.addProjectPath(project.id, repo);

    const listed = await roots.projectRoots(project.id);
    expect(listed[0]).toMatchObject({ path: repo, kind: 'path', worktree: null });
    // The worktrees after it, in git's order.
    expect(listed.slice(1).map((entry) => [entry.path, entry.kind]).sort()).toEqual([
      [path.join(dir, 'repo-codex-y'), 'worktree'],
      [path.join(repo, '.claude', 'worktrees', 'x'), 'worktree'],
    ]);
    expect(listed.find((entry) => entry.path === path.join(dir, 'repo-codex-y'))!.worktree).toMatchObject({ branch: 'codex-y', detached: false, prefix: '', of: repo });
  });

  it('a path in a subfolder: the same subfolder of each worktree', async () => {
    const project = await projects.createProject('web');
    await projects.addProjectPath(project.id, path.join(repo, 'web'));

    const paths = (await roots.projectRoots(project.id)).map((entry) => entry.path);
    expect(paths[0]).toBe(path.join(repo, 'web'));
    expect(paths.slice(1).sort()).toEqual([
      path.join(dir, 'repo-codex-y', 'web'),
      path.join(repo, '.claude', 'worktrees', 'x', 'web'),
    ]);
  });

  it('leaves out a worktree whose folder is gone, and one under the state dir', async () => {
    run(repo, 'worktree', 'add', '-q', '-b', 'denied', path.join(dir, 'state', 'wt'));
    const gone = path.join(dir, 'repo-gone');
    run(repo, 'worktree', 'add', '-q', '-b', 'gone', gone);
    await rm(gone, { recursive: true, force: true });
    const project = await projects.createProject('p');
    await projects.addProjectPath(project.id, repo);

    const paths = (await roots.projectRoots(project.id)).map((entry) => entry.path);
    expect(paths).not.toContain(gone);
    expect(paths).not.toContain(path.join(dir, 'state', 'wt'));
    expect(paths).toHaveLength(3);
  });

  it('none for a path outside git', async () => {
    const plain = path.join(dir, 'plain');
    await mkdir(plain);
    const project = await projects.createProject('plain');
    await projects.addProjectPath(project.id, plain);
    expect((await roots.projectRoots(project.id)).map((entry) => entry.kind)).toEqual(['path']);
  });

  it('the fence takes a worktree of the repo, not a folder beside it', async () => {
    const project = await projects.createProject('p');
    await projects.addProjectPath(project.id, repo);
    const other = path.join(dir, 'unrelated');
    await mkdir(other);

    await expect(repoPaths.resolveProjectRoot(project.id, path.join(dir, 'repo-codex-y'))).resolves.toMatchObject({ rootReal: path.join(dir, 'repo-codex-y') });
    await expect(repoPaths.resolveProjectRoot(project.id, other)).rejects.toMatchObject({ code: 'root_unknown' });
  });
});

describe('projectRootFor', () => {
  it('the deepest root holding the folder: a worktree inside the repo is its own', async () => {
    const project = await projects.createProject('p');
    await projects.addProjectPath(project.id, repo);
    const listed = await roots.projectRoots(project.id);
    const claude = path.join(repo, '.claude', 'worktrees', 'x');

    expect(await roots.projectRootFor(listed, path.join(claude, 'web'), claude)).toBe(claude);
    expect(await roots.projectRootFor(listed, path.join(dir, 'repo-codex-y'), path.join(dir, 'repo-codex-y'))).toBe(path.join(dir, 'repo-codex-y'));
    expect(await roots.projectRootFor(listed, repo, repo)).toBe(repo);
    expect(await roots.projectRootFor(listed, path.join(dir, 'elsewhere'), null)).toBeNull();
  });

  it('a folder of the checkout outside the path (another subfolder): that checkout\'s root', async () => {
    await mkdir(path.join(dir, 'repo-codex-y', 'api'), { recursive: true });
    const project = await projects.createProject('web');
    await projects.addProjectPath(project.id, path.join(repo, 'web'));
    const listed = await roots.projectRoots(project.id);

    expect(await roots.projectRootFor(listed, path.join(dir, 'repo-codex-y', 'api'), path.join(dir, 'repo-codex-y'))).toBe(path.join(dir, 'repo-codex-y', 'web'));
  });
});
