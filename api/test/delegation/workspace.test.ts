import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Delegation } from '../../src/contract/delegation.js';
import { delegationPorts } from '../../src/delegation/wiring.js';
import { branchExists, currentBranch } from '../../src/git/worktree.js';
import { git } from '../support/git-repo.js';

// A delegation's worktree against a real git repo in a temp folder.

// What a removed worktree left goes to tessera-fleet's sweep (ADR 0120): recorded here, never run.
const swept = vi.hoisted(() => [] as string[]);
vi.mock('../../src/host-load/worktree-leftovers.js', () => ({
  sweepRemovedWorktree: async (folder: string) => { swept.push(folder); return 'swept'; },
}));

let root: string;
let repo: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'delegation-ws-')));
  repo = path.join(root, 'proj');
  await mkdir(path.join(repo, 'api'), { recursive: true });
  await writeFile(path.join(repo, 'api', 'index.ts'), 'export {};\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const plan = (parentCwd: string, isolation: 'worktree' | 'shared' = 'worktree') => (
  delegationPorts.planWorkspace({ id: 'ab12cd34', branch: 'delegate/ab12cd34-json', parentCwd, isolation })
);

describe('a delegation\'s workspace', () => {
  it('plans a worktree in the folder beside the repo, in the same subfolder, from the current HEAD', async () => {
    const head = git(repo, 'rev-parse', 'HEAD');
    expect(await plan(path.join(repo, 'api'))).toEqual({
      isolation: 'worktree',
      repoRoot: repo,
      path: path.join(root, 'proj-worktrees', 'proj-delegate-ab12cd34', 'api'),
      worktree: path.join(root, 'proj-worktrees', 'proj-delegate-ab12cd34'),
      branch: 'delegate/ab12cd34-json',
      baseCommit: head,
      headAtDelivery: null,
    });
  });

  it('makes it on a new branch, takes it as it is a second time, and reads whether its work is committed', async () => {
    const workspace = await plan(path.join(repo, 'api'));
    await delegationPorts.ensureWorkspace(workspace);
    await delegationPorts.ensureWorkspace(workspace);
    expect(await currentBranch(workspace.worktree!)).toBe('delegate/ab12cd34-json');
    expect(await delegationPorts.workspaceState(workspace)).toEqual({ clean: true, head: workspace.baseCommit });

    // The brief and its folder never count as uncommitted work.
    const delegation = { id: 'ab12cd34', workspace, briefFile: path.join(workspace.path, '.hestia', 'delegations', 'ab12cd34', 'brief.md') } as Delegation;
    await delegationPorts.writeBrief(delegation, '# brief');
    expect((await delegationPorts.workspaceState(workspace)).clean).toBe(true);

    await writeFile(path.join(workspace.path, 'new.ts'), 'export const x = 1;\n');
    expect((await delegationPorts.workspaceState(workspace)).clean).toBe(false);
    git(workspace.path, 'add', '.');
    git(workspace.path, 'commit', '-q', '-m', 'work');
    const after = await delegationPorts.workspaceState(workspace);
    expect(after.clean).toBe(true);
    expect(after.head).not.toBe(workspace.baseCommit);
    // The delegating session's own checkout is untouched.
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it('refuses a folder already there on another branch', async () => {
    const workspace = await plan(path.join(repo, 'api'));
    await mkdir(workspace.worktree!, { recursive: true });
    await expect(delegationPorts.ensureWorkspace(workspace)).rejects.toThrow(/already exists/);
  });

  it('tells whether the delegating folder has uncommitted changes', async () => {
    expect(await delegationPorts.parentDirty(repo)).toBe(false);
    await writeFile(path.join(repo, 'api', 'index.ts'), 'export const changed = 1;\n');
    expect(await delegationPorts.parentDirty(repo)).toBe(true);
  });

  it('shares the folder when it is not a git repo, when asked, or with no commit to branch from', async () => {
    const plain = path.join(root, 'plain');
    await mkdir(plain);
    expect(await plan(plain)).toMatchObject({ isolation: 'shared', repoRoot: null, path: plain, branch: null, worktree: null });
    expect(await plan(path.join(repo, 'api'), 'shared')).toMatchObject({ isolation: 'shared', repoRoot: repo, path: path.join(repo, 'api'), branch: null });
    const empty = path.join(root, 'empty');
    await mkdir(empty);
    git(empty, 'init', '-q');
    expect(await plan(empty)).toMatchObject({ isolation: 'shared', baseCommit: null });
    expect(await delegationPorts.workspaceState(await plan(plain))).toEqual({ clean: true, head: null });
  });
});

describe('cleaning up a delegation\'s worktree', () => {
  const exists = (target: string) => stat(target).then(() => true, () => false);

  async function made() {
    const workspace = await plan(path.join(repo, 'api'));
    await delegationPorts.ensureWorkspace(workspace);
    // The brief and dependencies a delegate installed are ignored, and don't keep it.
    const delegation = { id: 'ab12cd34', workspace, briefFile: path.join(workspace.path, '.hestia', 'delegations', 'ab12cd34', 'brief.md') } as Delegation;
    await delegationPorts.writeBrief(delegation, '# brief');
    await writeFile(path.join(workspace.path, 'new.ts'), 'export const x = 1;\n');
    git(workspace.path, 'add', '.');
    git(workspace.path, 'commit', '-q', '-m', 'work');
    return workspace;
  }

  it('keeps a worktree with uncommitted work', async () => {
    const workspace = await made();
    expect(await delegationPorts.workspaceRemovable(workspace, { deleteBranch: false })).toBeNull();
    await writeFile(path.join(workspace.path, 'more.ts'), 'export {};\n');
    // Asked before the delegate's tmux is closed, and again when removing.
    expect(await delegationPorts.workspaceRemovable(workspace, { deleteBranch: false })).toMatchObject({ ok: false, code: 'workspace_dirty' });
    expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: false })).toMatchObject({ ok: false, code: 'workspace_dirty' });
    expect(await exists(workspace.worktree!)).toBe(true);
  });

  it('hands a moved-aside folder it could not delete to the sweep, and only that', async () => {
    const workspace = await made();
    await writeFile(path.join(workspace.worktree!, '.gitignore'), 'node_modules/\n');
    git(workspace.worktree!, 'add', '.gitignore');
    git(workspace.worktree!, 'commit', '-q', '-m', 'ignore');
    const locked = path.join(workspace.worktree!, 'node_modules', 'locked');
    await mkdir(locked, { recursive: true });
    await writeFile(path.join(locked, 'f.js'), '1');
    const { chmod } = await import('node:fs/promises');
    await chmod(locked, 0o500);                                              // its file can't be deleted
    swept.length = 0;
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: false })).toEqual({ ok: true, removed: true, branchDeleted: false });
      expect(swept).toHaveLength(1);
      expect(swept[0]!.slice(0, -13)).toBe(`${workspace.worktree}.removing-`);   // <worktree>.removing-<ms>
      expect(said.mock.calls.some(([line]) => String(line).startsWith('[git] worktree_aside_left:'))).toBe(true);
      await chmod(path.join(swept[0]!, 'node_modules', 'locked'), 0o700);
    } finally {
      said.mockRestore();
    }
  });

  it('removes a clean one, keeping its branch', async () => {
    const workspace = await made();
    swept.length = 0;
    expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: false })).toEqual({ ok: true, removed: true, branchDeleted: false });
    expect(await exists(workspace.worktree!)).toBe(false);
    expect(await branchExists(repo, workspace.branch!)).toBe(true);
    expect(swept).toEqual([]);                                               // deleted whole: nothing for the sweep
  });

  it('deletes the branch only once merged, refusing before removing anything', async () => {
    const workspace = await made();
    expect(await delegationPorts.workspaceRemovable(workspace, { deleteBranch: true })).toMatchObject({ ok: false, code: 'branch_not_merged' });
    expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: true })).toMatchObject({ ok: false, code: 'branch_not_merged' });
    expect(await exists(workspace.worktree!)).toBe(true);
    git(repo, 'merge', '-q', '--no-edit', workspace.branch!);
    expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: true })).toEqual({ ok: true, removed: true, branchDeleted: true });
    expect(await exists(workspace.worktree!)).toBe(false);
    expect(await branchExists(repo, workspace.branch!)).toBe(false);
  });

  it('deletes a merged branch whose upstream still has commits of a closed pull request', async () => {
    // 2026-11-20: the branch was merged into main, its remote branch kept the commits of a PR
    // closed unmerged, and `git branch -d` (which compares with the upstream) refused: close failed.
    const workspace = await made();
    const remote = path.join(root, 'remote.git');
    git(root, 'init', '-q', '--bare', remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(workspace.path, 'push', '-q', '-u', 'origin', workspace.branch!);
    await writeFile(path.join(workspace.path, 'closed.ts'), 'export const closed = 1;\n');
    git(workspace.path, 'add', '.');
    git(workspace.path, 'commit', '-q', '-m', 'closed PR');
    git(workspace.path, 'push', '-q', 'origin', workspace.branch!);
    git(workspace.path, 'reset', '-q', '--hard', 'HEAD~1');
    await writeFile(path.join(workspace.path, 'landed.ts'), 'export const landed = 1;\n');
    git(workspace.path, 'add', '.');
    git(workspace.path, 'commit', '-q', '-m', 'what landed');
    git(repo, 'merge', '-q', '--no-edit', workspace.branch!);
    expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: true })).toEqual({ ok: true, removed: true, branchDeleted: true });
    expect(await branchExists(repo, workspace.branch!)).toBe(false);
    expect(git(repo, 'config', '--list').includes(`branch.${workspace.branch!}.`)).toBe(false);
  });

  it('forgets a worktree removed by hand, and deletes the branch later', async () => {
    const workspace = await made();
    await rm(workspace.worktree!, { recursive: true, force: true });
    expect(await delegationPorts.removeWorkspace(workspace, { deleteBranch: false })).toEqual({ ok: true, removed: true, branchDeleted: false });
    expect(git(repo, 'worktree', 'list')).not.toContain('proj-delegate-ab12cd34');
    git(repo, 'merge', '-q', '--no-edit', workspace.branch!);
    const removed = { ...workspace, removedAt: '2026-10-06T10:00:00.000Z' };
    expect(await delegationPorts.removeWorkspace(removed, { deleteBranch: true })).toEqual({ ok: true, removed: false, branchDeleted: true });
  });
});
