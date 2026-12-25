import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SECRET_ENV_NAMES } from '../../src/programs/child-env.js';
import { resolveWorkflow } from '../../src/contract/workflow.js';
import { afterRemove, runInShell, type AfterRemoveRun } from '../../src/project-workflow/after-remove.js';

// After a ticket worktree is removed, the repo's own worktree.afterRemove
// (ADR 0098): run once per batch per repo, in the main folder, told which
// worktrees went; a failure logged, never thrown.

const TOOLS = { landScript: false, landCommand: false };
const withCommand = (afterRemove?: string) => async () =>
  resolveWorkflow({ json: { version: 1, ...(afterRemove ? { worktree: { afterRemove } } : {}) } }, TOOLS);

function recorder(result: Awaited<ReturnType<AfterRemoveRun>> = { ok: true }) {
  const runs: { command: string; cwd: string; worktrees: string[] }[] = [];
  let release: (() => void) | null = null;
  const run: AfterRemoveRun = async (command, cwd, env) => {
    runs.push({ command, cwd, worktrees: env.HESTIA_REMOVED_WORKTREES!.split('\n') });
    if (runs.length === 1) await new Promise<void>((resolve) => { release = resolve; });
    return result;
  };
  return { runs, run, release: () => release?.() };
}

describe('afterRemove', () => {
  it('runs the command in the repo main folder, naming the removed worktree', async () => {
    const r = recorder();
    const after = afterRemove({ workflows: withCommand('tools/dev/clean-caches'), run: r.run, log: () => {} });
    const done = after.removed('/repo', '/repo-worktrees/a');
    await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0));
    r.release();
    await done;
    expect(r.runs).toEqual([{ command: 'tools/dev/clean-caches', cwd: '/repo', worktrees: ['/repo-worktrees/a'] }]);
  });

  it('runs nothing for a repo that declares nothing', async () => {
    const r = recorder();
    await afterRemove({ workflows: withCommand(), run: r.run, log: () => {} }).removed('/repo', '/w/a');
    expect(r.runs).toEqual([]);
  });

  it('batches worktrees removed while a run goes on into one more run', async () => {
    const r = recorder();
    const after = afterRemove({ workflows: withCommand('clean'), run: r.run, log: () => {} });
    const first = after.removed('/repo', '/w/a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = after.removed('/repo', '/w/b');
    const third = after.removed('/repo', '/w/c');
    r.release();
    await Promise.all([first, second, third]);
    expect(r.runs.map((one) => one.worktrees)).toEqual([['/w/a'], ['/w/b', '/w/c']]);
  });

  it('logs a failure with its code and does not throw', async () => {
    const lines: string[] = [];
    const after = afterRemove({ workflows: withCommand('clean'), run: async () => ({ ok: false, reason: 'exit 2: no disk' }), log: (line) => lines.push(line) });
    await after.removed('/repo', '/w/a');
    expect(lines).toEqual(['[worktree_after_remove_failed] /repo: `clean` after removing /w/a: exit 2: no disk']);
  });

  it('runs a real shell command with the env and says its exit', async () => {
    expect(await runInShell('test "$HESTIA_REMOVED_WORKTREE" = /w/a', '/', { PATH: '/usr/bin:/bin', HESTIA_REMOVED_WORKTREE: '/w/a' })).toEqual({ ok: true });
    expect(await runInShell('echo nope >&2; exit 3', '/', { PATH: '/usr/bin:/bin' })).toEqual({ ok: false, reason: 'exit 3: nope' });
  });

  describe("the API's login secrets never reach the repo's command (Q-T1041)", () => {
    let dir = '';
    afterEach(async () => {
      vi.unstubAllEnvs();
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    async function envOfRun(env?: NodeJS.ProcessEnv): Promise<string> {
      dir = await mkdtemp(path.join(tmpdir(), 'after-remove-env-'));
      const out = path.join(dir, 'env.txt');
      const lines: string[] = [];
      await afterRemove({ workflows: withCommand(`env > '${out}'`), log: (line) => lines.push(line), ...(env ? { env } : {}) }).removed(dir, '/w/a');
      expect(lines).toEqual([]);
      return readFile(out, 'utf8');
    }

    it('leaves them out when the caller passes no env', async () => {
      for (const name of SECRET_ENV_NAMES) vi.stubEnv(name, `secret-${name}`);
      const seen = await envOfRun();
      expect(seen).toContain('HESTIA_REMOVED_WORKTREE=/w/a');
      for (const name of SECRET_ENV_NAMES) expect(seen).not.toContain(`${name}=`);
    });

    it('leaves them out even from an env the caller passes', async () => {
      const seen = await envOfRun({ PATH: '/usr/bin:/bin', ...Object.fromEntries(SECRET_ENV_NAMES.map((name) => [name, `secret-${name}`])) });
      expect(seen).toContain('HESTIA_REMOVED_WORKTREE=/w/a');
      for (const name of SECRET_ENV_NAMES) expect(seen).not.toContain(`${name}=`);
    });
  });
});
