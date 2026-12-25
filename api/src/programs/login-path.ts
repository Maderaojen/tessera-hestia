import os from 'node:os';
import path from 'node:path';
import { runProgram, type ProgramFailure } from './run-program.js';
import { hostScheduler, type Scheduler } from '../schedule/index.js';

// The PATH the user's own login shell builds: what the panes see, since
// every pane starts as one. The service's own PATH is a copy taken when it
// was installed, and a version manager's folders in it go stale (nvm
// removing the node a CLI was installed under: codex no longer found by the
// probes while the panes still start it). Read from the shell itself, now
// and then, so the probes find what a pane would.

const MARK = '__HESTIA_LOGIN_PATH__';
const SHELLS = new Set(['bash', 'zsh', 'sh', 'dash']);
// A zsh with plugins can take seconds; this runs in the background.
const TIMEOUT_MS = 15_000;
const REFRESH_MS = 10 * 60_000;

let dirs: string[] = [];

/** The login shell's PATH folders as last read; empty before the first read or when it can't be read. */
export function loginPathDirs(): string[] {
  return dirs;
}

/** The shell this user logs in with, when it's one whose syntax is known here. */
export function loginShell(): string | null {
  let shell: string | undefined;
  try {
    shell = os.userInfo().shell ?? undefined;
  } catch {
    shell = undefined;
  }
  shell ||= process.env.SHELL;
  return shell && path.isAbsolute(shell) && SHELLS.has(path.basename(shell)) ? shell : null;
}

/** The PATH between the markers in the shell's output; null when they aren't there. */
export function parseLoginPath(stdout: string): string[] | null {
  const match = new RegExp(`${MARK}(.*)${MARK}`).exec(stdout);
  if (!match) return null;
  return match[1]!.split(path.delimiter).filter((dir) => path.isAbsolute(dir));
}

/** Reads it once more (an interactive login shell: nvm and the like load from the rc files). */
export async function readLoginPath(shell = loginShell()): Promise<string[] | null> {
  if (!shell) return null;
  // What it printed counts even when it then failed (an rc file's error after the PATH line).
  const stdout = await runProgram(shell, ['-lic', `printf '\\n%s%s%s\\n' '${MARK}' "$PATH" '${MARK}'`], {
    timeoutMs: TIMEOUT_MS, maxBuffer: 256 * 1024, cwd: os.homedir(),
  }).then(({ stdout: out }) => out, (error: ProgramFailure) => error.stdout ?? '');
  return parseLoginPath(String(stdout));
}

/**
 * Reads it now and every few minutes after (main.ts), on the host's
 * schedule; a failed read keeps the last one. A second call takes the
 * first one's place. `read`, `intervalMs` and `schedule` are the tests'.
 * Returns how to stop (tests).
 */
export function startLoginPathRefresh(options: { read?: () => Promise<string[] | null>; intervalMs?: number; schedule?: Pick<Scheduler, 'every'> } = {}): () => void {
  const read = options.read ?? (() => readLoginPath());
  const refresh = async () => {
    const next = await read().catch(() => null);
    if (next) dirs = next;
  };
  const handle = (options.schedule ?? hostScheduler).every({ id: 'login-path', everyMs: options.intervalMs ?? REFRESH_MS, firstAfterMs: 0, run: refresh });
  return () => handle.stop();
}
