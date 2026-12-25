import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

// ADR 0061: a session's workspace says which project root the git view reads
// its checkout under — where the CLI went (EnterWorktree, a cd into Codex's
// worktree), not the folder the session started in.

const updateSession = vi.hoisted(() => vi.fn(async (_id: string, _patch: unknown) => undefined));
vi.mock('../../src/registry/index.js', () => ({ updateSession }));

let dir: string;
let repo: string;
const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });

beforeEach(async () => {
  vi.resetModules();
  updateSession.mockClear();
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-workspace-root-')));
  process.env.HESTIA_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'repo');
  run(dir, 'init', '-q', '-b', 'main', repo);
  run(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const { provideSpawnedRecords } = await import('../../src/spawn/records.js');
  provideSpawnedRecords({ delegations: async () => [], forks: async () => [] });
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(dir, { recursive: true, force: true });
});

async function refreshIn(cliFolder: string, projectId: string) {
  const { refreshWorkspace, __resetWorkspaceChecksForTests } = await import('../../src/sync/workspace.js');
  __resetWorkspaceChecksForTests();
  const transcript = path.join(dir, `t-${Math.random()}.jsonl`);
  await writeFile(transcript, `${JSON.stringify({ type: 'user', cwd: repo })}\n${JSON.stringify({ type: 'assistant', cwd: cliFolder })}\n`);
  const session = {
    id: 's1', status: 'ready', turnPhase: 'idle', cwd: repo, projectId, provider: 'claude', workspace: null,
    activeConversationId: 'c1', conversations: [{ id: 'c1', provider: 'claude', transcript: { file: transcript } }],
  } as unknown as ManagedSession;
  await refreshWorkspace(session, 0);
  return (updateSession.mock.calls.at(-1)?.[1] as { workspace?: { root: string; branch: string | null; projectRoot?: string | null } } | undefined)?.workspace;
}

describe('a session\'s project root', () => {
  it('follows the CLI into Claude Code\'s worktree and into Codex\'s beside the repo', async () => {
    const projects = await import('../../src/project-store/index.js');
    const project = await projects.createProject('p');
    await projects.addProjectPath(project.id, repo);
    const claude = path.join(repo, '.claude', 'worktrees', 'x');
    const codex = path.join(dir, 'repo-codex');
    run(repo, 'worktree', 'add', '-q', '-b', 'claude-x', claude);
    run(repo, 'worktree', 'add', '-q', '-b', 'codex-y', codex);

    expect(await refreshIn(claude, project.id)).toMatchObject({ root: claude, branch: 'claude-x', linkedWorktree: true, projectRoot: claude });
    expect(await refreshIn(codex, project.id)).toMatchObject({ root: codex, branch: 'codex-y', projectRoot: codex });
    expect(await refreshIn(repo, project.id)).toMatchObject({ root: repo, branch: 'main', projectRoot: repo });
  });

  it('null when the checkout isn\'t the project\'s', async () => {
    const projects = await import('../../src/project-store/index.js');
    const project = await projects.createProject('elsewhere');
    const other = path.join(dir, 'other');
    run(dir, 'init', '-q', '-b', 'main', other);
    await projects.addProjectPath(project.id, other);

    expect(await refreshIn(repo, project.id)).toMatchObject({ root: repo, projectRoot: null });
  });
});
