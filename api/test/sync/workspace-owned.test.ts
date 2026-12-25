import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';
import { git } from '../support/git-repo.js';

const updateSession = vi.hoisted(() => vi.fn(async (_id: string, _patch: { workspace: unknown }) => undefined));
vi.mock('../../src/registry/index.js', () => ({ updateSession }));
const { __resetWorkspaceChecksForTests, refreshWorkspace } = await import('../../src/sync/workspace.js');
const { addWorktreeOwner } = await import('../../src/sync/worktree-owners.js');

// The status bar's branch (desktop/v2/statusBar/items/BranchItem.vue), as
// the dev flow of ADR 0085 runs: a session works on a ticket's worktree
// from the main checkout (`cd <worktree> && …` in each command, files
// written from the shell, nothing its transcript shows), and the pull
// request merges on GitHub, this main pulled only later.

let dir: string;

let origin: string;
let seed: string;
let checkout: string;
let tree: string;
let base: string;
let stop: (() => void) | null = null;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-workspace-owned-')));
  origin = path.join(dir, 'origin.git');
  seed = path.join(dir, 'seed');
  git(dir, 'init', '-q', '--bare', origin);
  git(dir, 'clone', '-q', origin, seed);
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(seed, 'push', '-q', 'origin', 'HEAD:main');
  checkout = path.join(dir, 'checkout');
  git(dir, 'clone', '-q', origin, checkout);
  tree = path.join(dir, 'checkout-ticket');
  git(checkout, 'worktree', 'add', '-q', '-b', 'ticket/abc', tree);
  base = git(tree, 'rev-parse', 'HEAD');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  __resetWorkspaceChecksForTests();
  updateSession.mockClear();
});
afterEach(() => {
  stop?.();
  stop = null;
});

// No transcript to read: the CLI stands in the main checkout.
const session = () => ({ id: 's1', status: 'ready', turnPhase: 'idle', cwd: checkout, projectId: 'p', provider: null, activeConversationId: null, workspace: null }) as unknown as ManagedSession;
const shown = () => (updateSession.mock.calls.at(-1)?.[1].workspace ?? null) as { branch: string | null; linkedWorktree: boolean } | null;

describe('the branch a session works on, told by whoever made its worktree', () => {
  it('the ticket\'s branch from the moment its worktree is made, before any commit', async () => {
    stop = addWorktreeOwner(async (id) => (id === 's1' ? { path: tree, baseCommit: base } : null));
    await refreshWorkspace(session(), 0);
    expect(shown()).toMatchObject({ branch: 'ticket/abc', linkedWorktree: true });
  });

  it('without an owner (the ledger module removed): the CLI\'s folder, as before', async () => {
    await refreshWorkspace(session(), 0);
    expect(shown()).toMatchObject({ branch: 'main', linkedWorktree: false });
  });

  it('back to main once the pull request merged on GitHub and was fetched, before this main is pulled', async () => {
    stop = addWorktreeOwner(async () => ({ path: tree, baseCommit: base }));
    await writeFile(path.join(tree, 'work.txt'), 'work\n');
    git(tree, 'add', 'work.txt');
    git(tree, 'commit', '-q', '-m', 'work');
    git(tree, 'push', '-q', 'origin', 'ticket/abc');
    await refreshWorkspace(session(), 0);
    expect(shown()).toMatchObject({ branch: 'ticket/abc' });

    git(seed, 'fetch', '-q', 'origin');
    git(seed, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'origin/ticket/abc');
    git(seed, 'push', '-q', 'origin', 'HEAD:main');
    git(checkout, 'fetch', '-q', 'origin');
    __resetWorkspaceChecksForTests();
    await refreshWorkspace(session(), 0);
    expect(shown()).toMatchObject({ branch: 'main', linkedWorktree: false });
  });
});
