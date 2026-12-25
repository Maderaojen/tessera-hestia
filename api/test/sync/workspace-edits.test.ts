import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

// The status bar's branch is the one the conversation works on: where it last
// changed a file (Claude's Edit/Write), not where its CLI cd'd back to to
// merge or deploy; once that worktree is merged, or gone, the CLI's folder
// again (「合併後退回顯示 main」, 2026-11-06).

const updateSession = vi.hoisted(() => vi.fn(async (_id: string, _patch: unknown) => undefined));
vi.mock('../../src/registry/index.js', () => ({ updateSession }));

let dir: string;
let repo: string;
let tree: string;
const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });

beforeEach(async () => {
  vi.resetModules();
  updateSession.mockClear();
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-workspace-edits-')));
  process.env.HESTIA_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'repo');
  run(dir, 'init', '-q', '-b', 'main', repo);
  run(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  tree = path.join(repo, '.claude', 'worktrees', 'x');
  run(repo, 'worktree', 'add', '-q', '-b', 'feat-x', tree);
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(dir, { recursive: true, force: true });
});

const edit = (file: string, cwd = repo) => JSON.stringify({
  type: 'assistant', cwd, message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }] },
});
const write = (file: string, cwd = repo) => JSON.stringify({
  type: 'assistant', cwd, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: file, content: 'x' } }] },
});
const entry = (cwd: string) => JSON.stringify({ type: 'user', cwd });

async function branchAfter(lines: string[]) {
  const { refreshWorkspace, __resetWorkspaceChecksForTests } = await import('../../src/sync/workspace.js');
  __resetWorkspaceChecksForTests();
  const transcript = path.join(dir, `t-${Math.random()}.jsonl`);
  await writeFile(transcript, `${lines.join('\n')}\n`);
  const session = {
    id: 's1', status: 'ready', turnPhase: 'idle', cwd: repo, projectId: 'none', provider: 'claude', workspace: null,
    activeConversationId: 'c1', conversations: [{ id: 'c1', provider: 'claude', transcript: { file: transcript } }],
  } as unknown as ManagedSession;
  await refreshWorkspace(session, 0);
  return (updateSession.mock.calls.at(-1)?.[1] as { workspace?: { root: string; branch: string | null } } | undefined)?.workspace;
}

describe('the branch a conversation works on', () => {
  it('stays on the worktree the CLI worked in (files changed from the shell) after it cd\'s back', async () => {
    await writeFile(path.join(tree, 'a.txt'), 'b');
    await mkdir(path.join(repo, 'web'));
    expect(await branchAfter([entry(repo), entry(tree), entry(path.join(repo, 'web')), entry(repo)])).toMatchObject({ root: tree, branch: 'feat-x' });
  });

  it('a merged worktree ends the search: an older one still open isn\'t shown', async () => {
    const older = path.join(repo, '.claude', 'worktrees', 'old');
    run(repo, 'worktree', 'add', '-q', '-b', 'old', older);
    await writeFile(path.join(older, 'o.txt'), 'o');
    expect(await branchAfter([entry(older), entry(tree), entry(repo)])).toMatchObject({ root: repo, branch: 'main' });
  });

  it('stays on the worktree it edits in after the CLI cd\'s back to the main checkout', async () => {
    await writeFile(path.join(tree, 'a.txt'), 'b');
    expect(await branchAfter([entry(tree), edit(path.join(tree, 'a.txt'), tree), entry(repo)])).toMatchObject({ root: tree, branch: 'feat-x' });
  });

  it('skips a file written outside any repo (a scratchpad, a memory file)', async () => {
    const scratch = path.join(dir, 'scratch');
    await mkdir(scratch);
    await writeFile(path.join(tree, 'a.txt'), 'b');
    expect(await branchAfter([edit(path.join(tree, 'a.txt'), tree), write(path.join(scratch, 'n.md')), entry(repo)]))
      .toMatchObject({ root: tree, branch: 'feat-x' });
  });

  it('back to the CLI\'s folder once that worktree is merged into main', async () => {
    await writeFile(path.join(tree, 'a.txt'), 'b');
    run(tree, 'add', 'a.txt');
    run(tree, 'commit', '-q', '-m', 'a');
    expect(await branchAfter([edit(path.join(tree, 'a.txt'), tree), entry(repo)])).toMatchObject({ branch: 'feat-x' });
    run(repo, 'merge', '-q', '--ff-only', 'feat-x');
    expect(await branchAfter([edit(path.join(tree, 'a.txt'), tree), entry(repo)])).toMatchObject({ root: repo, branch: 'main' });
  });

  it('back to the CLI\'s folder once that worktree is removed', async () => {
    const file = path.join(tree, 'a.txt');
    run(repo, 'worktree', 'remove', '--force', tree);
    expect(await branchAfter([edit(file, tree), entry(repo)])).toMatchObject({ root: repo, branch: 'main' });
  });

  it('a later edit in the main checkout is main', async () => {
    await writeFile(path.join(tree, 'a.txt'), 'b');
    expect(await branchAfter([edit(path.join(tree, 'a.txt'), tree), edit(path.join(repo, 'b.txt'))])).toMatchObject({ root: repo, branch: 'main' });
  });
});
