import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { ShellRun, ShellRunError } from '../../contract/shellRuns.js';

// Running one `!` command the way a terminal would, but with nobody at its
// keyboard: the user's shell (`$SHELL -c`), in the conversation's folder,
// with its account's environment; nothing on stdin (a command waiting for
// input sees its end at once), no pager, no prompts; in a process group of
// its own, killed whole when it takes too long. Each stream keeps its first
// `streamBytes` and drains the rest. What a run becomes is told to
// `onChange` as it goes (the output a few times a second while it runs).

export type RunnerDeps = {
  now(): Date;
  newId(): string;
  timeoutMs: number;
  killGraceMs: number;
  streamBytes: number;
  /** How often a running command's output so far is told, at most. */
  progressMs?: number;
  onChange(sessionId: string, run: ShellRun): void;
};

export type RunEnvironment = { cwd: string; env: NodeJS.ProcessEnv } | { error: 'account_unavailable' };

// Programs that only make sense at a keyboard: refused, not left to time out.
const ALWAYS_INTERACTIVE = new Set(['vim', 'vi', 'nvim', 'nano', 'emacs', 'less', 'more', 'top', 'htop', 'btop', 'man', 'watch']);
// Interactive when given nothing to run: a shell or a language's prompt.
const BARE_INTERACTIVE = new Set(['bash', 'zsh', 'sh', 'fish', 'python', 'python3', 'node', 'irb', 'ssh']);

/** Whether `command` starts a program that waits for someone at a keyboard (vim, a bare `python`, `ssh host`). */
export function isInteractiveCommand(command: string): boolean {
  const words = command.trim().split(/\s+/).filter(Boolean);
  // Leading assignments (`FOO=1 vim`) aren't the program.
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
  const program = words[0] ? path.basename(words[0]) : '';
  if (ALWAYS_INTERACTIVE.has(program)) return true;
  if (!BARE_INTERACTIVE.has(program)) return false;
  const operands = words.slice(1).filter((word) => !word.startsWith('-'));
  // ssh's first operand is the host; a command after it runs and ends.
  return program === 'ssh' ? operands.length <= 1 : words.length === 1;
}

/** One stream's first `limit` bytes, the rest drained. */
class Capped {
  private chunks: Buffer[] = [];
  private bytes = 0;
  over = false;
  constructor(private readonly limit: number) {}
  add(chunk: Buffer): void {
    const room = this.limit - this.bytes;
    if (room <= 0) {
      this.over = true;
      return;
    }
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (chunk.length > room) this.over = true;
    this.chunks.push(kept);
    this.bytes += kept.length;
  }
  text(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch { /* already gone */ }
}

export function createShellRunner(deps: RunnerDeps) {
  // One run at a time in a session: a second waits for nobody, it is refused.
  const running = new Map<string, string>();

  function begun(conversationId: string, command: string): ShellRun {
    return {
      id: deps.newId(), conversationId, command, startedAt: deps.now().toISOString(), endedAt: null,
      state: 'running', exitCode: null, signal: null, stdout: '', stderr: '', error: null,
    };
  }
  function failed(sessionId: string, run: ShellRun, error: ShellRunError): ShellRun {
    const ended: ShellRun = { ...run, state: 'failed', endedAt: deps.now().toISOString(), error };
    deps.onChange(sessionId, ended);
    return ended;
  }

  /**
   * Starts `command` (as typed, without its `!`) for a session's
   * conversation: the run as it begins (or as it failed before it could),
   * told to onChange too; its end is told when it comes.
   */
  async function start(sessionId: string, conversationId: string, command: string, environment: () => Promise<RunEnvironment>): Promise<ShellRun> {
    const run = begun(conversationId, command);
    if (running.has(sessionId)) return failed(sessionId, run, 'busy');
    if (isInteractiveCommand(command)) return failed(sessionId, run, 'interactive_command');
    running.set(sessionId, run.id);
    try {
      const where = await environment();
      if ('error' in where) return done(sessionId, failed(sessionId, run, where.error));
      const folder = await stat(where.cwd).catch(() => null);
      if (!folder?.isDirectory()) return done(sessionId, failed(sessionId, run, 'cwd_missing'));
      deps.onChange(sessionId, run);
      spawnRun(sessionId, run, where);
      return run;
    } catch {
      return done(sessionId, failed(sessionId, run, 'spawn_failed'));
    }
  }
  function done(sessionId: string, run: ShellRun): ShellRun {
    running.delete(sessionId);
    return run;
  }

  function spawnRun(sessionId: string, run: ShellRun, where: { cwd: string; env: NodeJS.ProcessEnv }): void {
    const env: NodeJS.ProcessEnv = { ...where.env, TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' };
    const shell = where.env.SHELL || '/bin/sh';
    const stdout = new Capped(deps.streamBytes);
    const stderr = new Capped(deps.streamBytes);
    let timedOut = false;
    let settled = false;
    let killer: ReturnType<typeof setTimeout> | null = null;
    let progress: ReturnType<typeof setTimeout> | null = null;
    const child = spawn(shell, ['-c', run.command], { cwd: where.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const current = (): ShellRun => ({
      ...run, stdout: stdout.text(), stderr: stderr.text(), ...(stdout.over || stderr.over ? { truncated: true as const } : {}),
    });
    const tellProgress = () => {
      if (progress || settled) return;
      progress = setTimeout(() => {
        progress = null;
        if (!settled) deps.onChange(sessionId, current());
      }, deps.progressMs ?? 250);
      progress.unref?.();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid, 'SIGTERM');
      killer = setTimeout(() => killGroup(child.pid, 'SIGKILL'), deps.killGraceMs);
      killer.unref?.();
    }, deps.timeoutMs);
    timer.unref?.();
    const finish = (ended: Partial<ShellRun>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      if (progress) clearTimeout(progress);
      running.delete(sessionId);
      deps.onChange(sessionId, { ...current(), endedAt: deps.now().toISOString(), ...ended });
    };
    child.stdout?.on('data', (chunk: Buffer) => { stdout.add(chunk); tellProgress(); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr.add(chunk); tellProgress(); });
    child.on('error', () => finish({ state: 'failed', error: 'spawn_failed' }));
    // The shell is done: whatever it left running in its group goes too, so
    // its pipes close and the run ends now, not when a leftover does.
    child.on('exit', () => killGroup(child.pid, 'SIGTERM'));
    child.on('close', (code, signal) => {
      if (timedOut) finish({ state: 'failed', error: 'timeout', exitCode: code, signal });
      else finish({ state: 'done', exitCode: code, signal });
    });
  }

  return {
    start,
    /** Whether a run of the session is going now. */
    isRunning: (sessionId: string): boolean => running.has(sessionId),
  };
}

export type ShellRunner = ReturnType<typeof createShellRunner>;
