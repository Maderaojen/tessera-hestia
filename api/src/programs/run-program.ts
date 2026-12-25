import { execFile } from 'node:child_process';
import { childEnv } from './child-env.js';
import { commandPath, forgetCommandPath, isMissingProgram } from './command-path.js';

// The one way the backend runs a program once and reads what it printed
// (tmux, ps, gh, fleet, a CLI's status or model list, `sh -c` for a repo's
// own command…). Never through a shell of its own (argv, no interpolation).
// The program's environment is always childEnv(): the caller's `env`, or
// the API's own, without the login secrets (child-env.ts, Q-T1041). It is
// started by its full path, found once (command-path.ts), and looked up
// again when that path is gone. stdin gets `input`, or is closed at once,
// so a program that would wait for input doesn't hang until the timeout.
// A failure is execFile's own error, unchanged: `code` (exit code, or
// ENOENT), `killed` (the timeout or the signal stopped it), `stdout` and
// `stderr` as far as they got.
//
// Not for what runs on and is read as it goes (a processor's CLI, a shell
// command, a login): those spawn on their own. git has its own runner
// (git/run.ts: a pool, bytes, its errors).

export type RunProgramOptions = {
  /** The base environment; childEnv() of it is what the program gets. Default: the API's own. */
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Stopped after this long (none: no limit). */
  timeoutMs?: number;
  /** The signal the timeout stops it with (execFile's default: SIGTERM). */
  killSignal?: NodeJS.Signals;
  /** The most of stdout or stderr kept (execFile's default: 1 MiB). */
  maxBuffer?: number;
  signal?: AbortSignal;
  /** Written to its stdin, which is then closed. */
  input?: string;
};

export type ProgramOutput = { stdout: string; stderr: string };

/** What a run that failed throws (execFile's error). */
export type ProgramFailure = Error & { code?: number | string; killed?: boolean; signal?: NodeJS.Signals | null; stdout?: string; stderr?: string };

const DEFAULT_MAX_BUFFER = 1024 * 1024;

function start(program: string, args: readonly string[], env: NodeJS.ProcessEnv, options: RunProgramOptions): Promise<ProgramOutput> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, [...args], {
      env,
      encoding: 'utf8',
      maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
      ...(options.killSignal ? { killSignal: options.killSignal } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    }, (error, stdout, stderr) => {
      if (!error) { resolve({ stdout, stderr }); return; }
      const failure = error as ProgramFailure;
      failure.stdout ??= stdout;
      failure.stderr ??= stderr;
      reject(failure);
    });
    // A program that exits before reading closes the pipe first: EPIPE then
    // is expected, and the exit says how it went. Unhandled, the stream's
    // own error would crash the API.
    child?.stdin?.on?.('error', () => undefined);
    child?.stdin?.end(options.input);
  });
}

/** Runs `file` with `args` once; its stdout and stderr. Throws a ProgramFailure when it can't start, exits non-zero or times out. */
export async function runProgram(file: string, args: readonly string[], options: RunProgramOptions = {}): Promise<ProgramOutput> {
  const env = childEnv(options.env);
  const program = commandPath(file, env.PATH);
  try {
    return await start(program, args, env, options);
  } catch (error) {
    if (program === file || !isMissingProgram(error)) throw error;
    forgetCommandPath(file);
    return start(commandPath(file, env.PATH), args, env, options);
  }
}

/** A ProgramFailure's text for a log: timed out, or its exit code, then the end of what it printed. */
export function failureReason(error: unknown, tail = 500): string {
  const failure = error as ProgramFailure;
  const printed = `${failure.stderr || failure.stdout || ''}`.trim().slice(-tail);
  const how = failure.killed ? 'timed out' : `exit ${failure.code ?? '?'}`;
  return `${how}${printed ? `: ${printed}` : ''}`;
}
