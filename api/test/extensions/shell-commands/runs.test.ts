import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ShellRun } from '../../../src/contract/shellRuns.js';
import { createShellRuns, type ShellRunsDeps } from '../../../src/extensions/shell-commands/runs.js';
import { isInteractiveCommand } from '../../../src/extensions/shell-commands/runner.js';
import { shellRunsStore, withRun } from '../../../src/extensions/shell-commands/store.js';

// Running a `!` command for a CLI that doesn't.
const folder = () => mkdtempSync(path.join(os.tmpdir(), 'hestia-shell-runs-'));

function setUp(options: Omit<ShellRunsDeps, 'store'> = {}) {
  const dir = folder();
  const file = path.join(dir, 'shell-commands.json');
  const runs = createShellRuns({ ...options, store: shellRunsStore(file) });
  const env = { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, SHELL: '/bin/sh' } };
  // The run once it has ended.
  async function run(command: string, where: Parameters<typeof runs.start>[3] = async () => env): Promise<ShellRun> {
    const ended = new Promise<ShellRun>((resolve) => {
      const off = runs.onChanged((_session, changed) => {
        if (changed.state !== 'running') { off(); resolve(changed); }
      });
    });
    await runs.start('s1', 'c1', command, where);
    return ended;
  }
  return { dir, file, runs, env, run };
}

describe('a `!` command Hestia runs', () => {
  it('keeps what it printed on each stream and how it exited', async () => {
    const { run } = setUp();
    const ended = await run('echo out; echo err >&2; exit 3');
    expect(ended).toMatchObject({ state: 'done', exitCode: 3, stdout: 'out\n', stderr: 'err\n', error: null, command: 'echo out; echo err >&2; exit 3', conversationId: 'c1' });
    expect(ended.endedAt).not.toBeNull();
  });

  it('runs with the environment it is handed, in its folder', async () => {
    const { run, dir } = setUp();
    const ended = await run('echo "$HOME"; pwd -P; echo "$PAGER $GIT_TERMINAL_PROMPT"');
    const real = (await import('node:fs')).realpathSync(dir);
    expect(ended.stdout).toBe(`${dir}\n${real}\ncat 0\n`);
  });

  it('gives a command reading its input nothing to wait for', async () => {
    const { run } = setUp({ timeoutMs: 5_000 });
    expect(await run('cat; echo done')).toMatchObject({ state: 'done', exitCode: 0, stdout: 'done\n' });
  });

  it('stops one that takes too long, everything it started with it', async () => {
    const { run } = setUp({ timeoutMs: 300, killGraceMs: 200 });
    const ended = await run('sleep 30 & echo $!; wait');
    expect(ended).toMatchObject({ state: 'failed', error: 'timeout' });
    const pid = Number(ended.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3_000 });
  });

  it('keeps the start of a long output and says it was cut', async () => {
    const { run } = setUp({ streamBytes: 1000 });
    const ended = await run('head -c 5000 /dev/zero | tr "\\0" a');
    expect(ended.stdout).toBe('a'.repeat(1000));
    expect(ended.truncated).toBe(true);
    expect(ended.exitCode).toBe(0);
  });

  it('refuses a program that waits for someone at a keyboard', async () => {
    const { run } = setUp();
    expect(await run('vim notes.txt')).toMatchObject({ state: 'failed', error: 'interactive_command', exitCode: null });
    expect(isInteractiveCommand('python3')).toBe(true);
    expect(isInteractiveCommand('python3 -c "print(1)"')).toBe(false);
    expect(isInteractiveCommand('ssh host')).toBe(true);
    expect(isInteractiveCommand('ssh host uptime')).toBe(false);
    expect(isInteractiveCommand('EDITOR=x less file')).toBe(true);
    expect(isInteractiveCommand('git status')).toBe(false);
  });

  it('says so when the folder is gone, or the account can\'t be run as', async () => {
    const { run, env } = setUp();
    expect(await run('ls', async () => ({ ...env, cwd: path.join(env.cwd, 'gone') }))).toMatchObject({ state: 'failed', error: 'cwd_missing' });
    expect(await run('ls', async () => ({ error: 'account_unavailable' }))).toMatchObject({ state: 'failed', error: 'account_unavailable' });
  });

  it('runs one at a time in a session', async () => {
    const { runs, env, run } = setUp();
    const first = await runs.start('s1', 'c1', 'sleep 0.5', async () => env);
    expect(first.state).toBe('running');
    expect(await run('echo second')).toMatchObject({ state: 'failed', error: 'busy' });
    // Another session isn't held.
    expect((await runs.start('s2', 'c9', 'true', async () => env)).state).toBe('running');
  });

  it('keeps the runs in its file, and a restart fails the ones it cut off', async () => {
    const { file, run, runs } = setUp();
    await run('echo kept');
    await runs.settled();
    expect((await runs.list('s1')).map((entry) => entry.stdout)).toEqual(['kept\n']);

    const cut: ShellRun = { id: 'r-cut', conversationId: 'c1', command: 'sleep 9', startedAt: '2026-12-03T00:00:00Z', endedAt: null, state: 'running', exitCode: null, signal: null, stdout: '', stderr: '', error: null };
    writeFileSync(file, JSON.stringify({ version: 1, sessions: { s1: [cut], gone: [{ ...cut, id: 'r-gone' }] } }));
    const after = createShellRuns({ store: shellRunsStore(file), now: () => new Date('2026-12-03T01:00:00Z') });
    await after.recover(async (id) => id === 's1');
    expect(await after.list('s1')).toEqual([{ ...cut, state: 'failed', error: 'interrupted', endedAt: '2026-12-03T01:00:00.000Z' }]);
    expect(await after.list('gone')).toEqual([]);
  });

  it('keeps each conversation\'s latest runs only', () => {
    const make = (id: string, conversationId: string): ShellRun => ({ id, conversationId, command: 'x', startedAt: '', endedAt: null, state: 'done', exitCode: 0, signal: null, stdout: '', stderr: '', error: null });
    let runs: ShellRun[] = [];
    for (const id of ['a1', 'b1', 'a2', 'a3']) runs = withRun(runs, make(id, id[0]!), 2);
    expect(runs.map((run) => run.id)).toEqual(['b1', 'a2', 'a3']);
  });
});
