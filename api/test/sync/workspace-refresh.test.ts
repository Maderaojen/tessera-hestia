import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

const updateSession = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../src/registry/index.js', () => ({ updateSession }));
const { __resetWorkspaceChecksForTests, refreshWorkspace, WORKSPACE_IDLE_REFRESH_MS, WORKSPACE_REFRESH_MS } = await import('../../src/sync/workspace.js');

// ADR 0048: every session's branch was read with git every 5 s, idle or not —
// about a third of the processes a poll pass started on dev.
let repo: string;
beforeAll(async () => {
  repo = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-workspace-refresh-')));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
});
afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});
beforeEach(() => {
  __resetWorkspaceChecksForTests();
  updateSession.mockClear();
});

async function gitRuns(run: () => Promise<void>): Promise<number> {
  let count = 0;
  const listener = (message: unknown) => {
    if ((message as { options?: { file?: string } }).options?.file === 'git') count += 1;
  };
  subscribe('tracing:child_process.spawn:start', listener);
  try {
    await run();
  } finally {
    unsubscribe('tracing:child_process.spawn:start', listener);
  }
  return count;
}

const session = (turnPhase: 'idle' | 'replying') =>
  ({ id: 's1', status: 'ready', turnPhase, cwd: repo, provider: null, activeConversationId: null, workspace: null }) as unknown as ManagedSession;
const branchWritten = () => (updateSession.mock.calls.at(-1) as unknown as [string, { workspace: { branch: string | null } }] | undefined)?.[1].workspace.branch;
const switchTo = (branch: string) => execFileSync('git', ['-C', repo, 'checkout', '-q', '-b', branch]);

describe('reading a session\'s branch', () => {
  it('waits a minute between looks while the session is idle and its transcript hasn\'t changed', async () => {
    await refreshWorkspace(session('idle'), 0);
    expect(branchWritten()).toBe('main');
    switchTo('idle-other');
    await refreshWorkspace(session('idle'), WORKSPACE_REFRESH_MS + 1);
    await refreshWorkspace(session('idle'), WORKSPACE_IDLE_REFRESH_MS - 1);
    expect(updateSession).toHaveBeenCalledTimes(1);
    await refreshWorkspace(session('idle'), WORKSPACE_IDLE_REFRESH_MS);
    expect(branchWritten()).toBe('idle-other');
  });

  it('keeps looking every few seconds while a reply is under way', async () => {
    await refreshWorkspace(session('replying'), 0);
    switchTo('replying-other');
    await refreshWorkspace(session('replying'), WORKSPACE_REFRESH_MS - 1);
    expect(branchWritten()).not.toBe('replying-other');
    await refreshWorkspace(session('replying'), WORKSPACE_REFRESH_MS);
    expect(branchWritten()).toBe('replying-other');
  });

  // Q-T1003: a look that finds nothing changed in the checkout asks git nothing.
  it('looks again without git while the checkout is as it was', async () => {
    await refreshWorkspace(session('replying'), 0);
    expect(await gitRuns(() => refreshWorkspace(session('replying'), WORKSPACE_REFRESH_MS))).toBe(0);
    switchTo('third');
    expect(await gitRuns(() => refreshWorkspace(session('replying'), 2 * WORKSPACE_REFRESH_MS))).toBeGreaterThan(0);
    expect(branchWritten()).toBe('third');
  });
});
