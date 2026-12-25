// Running tmux for the tmux multiplexer (index.ts, ADR 0079): the one
// runner every tmux command here goes through, which server a session is
// on, and forgetting what was read of tmux once something changes it. The
// only place in the backend that runs tmux for a session
// (scripts/check-multiplexer-boundary.mjs). Its words are tmux's (pane,
// socket, send-keys); the rest of Hestia sees them only as the interface's.
// The commands themselves: sessions.ts, panes.ts, capture.ts, liveness.ts,
// shell-context.ts, input.ts, launch-line.ts.
import { TMUX_SOCKET } from '../../config.js';
import { invalidatePassSnapshot } from '../../host-load/pass-snapshot.js';
import { wakePoller } from '../../host-load/poll-cadence.js';
import { runProgram } from '../../programs/run-program.js';

// Every call below runs tmux via runProgram (argv array, no shell
// interpolation) so pane text, cwd paths, etc. never pass through a shell
// and can't be used for command injection. The env drops the API's secrets:
// a tmux server started by one of these calls keeps its environment for
// every pane it ever creates.
// `socket`: the `-L` server to run on; null is the user's default server.
// tmux commands that only read; any other changes what a poll pass took
// of tmux (host-load/pass-snapshot.ts).
const READS = new Set(['display-message', 'list-panes', 'list-sessions', 'list-windows', 'capture-pane', 'show-options', 'show-environment', 'has-session', 'show-buffer']);

/** tmux's own command separator in an argument list: an argument that is data never is one (tmuxArgv). */
export const THEN: unique symbol = Symbol('tmux ;');
export type TmuxArg = string | typeof THEN;

/**
 * The argv tmux gets for `args`. tmux reads any argument *ending* in `;`
 * as the end of a command, wherever it is: `send-keys -l -- 'hello;'`
 * types `hello`, `respawn-pane -c '/a;'` drops the `;`, `new-session -c
 * '/a;'` fails (tmux 3.8, 2026-11-17). tmux(1) escapes that `;` as `\;`,
 * which every tmux reads back as `;`. An argument already ending in `\;`
 * has no escape tmux versions agree on (3.8 drops backslashes before it),
 * so it is refused, never passed changed; typed text never gets here with
 * one (literalKeys sends its last `;`s by their byte).
 */
export function tmuxArgv(args: readonly TmuxArg[]): string[] {
  return args.map((arg) => {
    if (arg === THEN) return ';';
    if (!arg.endsWith(';')) return arg;
    if (arg.endsWith('\\;')) throw new TmuxError(`tmux_argument_unsupported: an argument ending in "\\;" (${JSON.stringify(arg.slice(-32))})`);
    return `${arg.slice(0, -1)}\\;`;
  });
}

/** Runs tmux (programs/run-program.ts: by its full path, found once). */
export async function execTmux(argv: string[], options: { signal?: AbortSignal; maxBuffer?: number } = {}): Promise<string> {
  return (await runProgram('tmux', argv, options)).stdout;
}

export async function tmux(args: TmuxArg[], socket: string | null = null): Promise<string> {
  const writes = !READS.has(typeof args[0] === 'string' ? args[0] : '');
  if (writes) {
    changedTmux();
    // Input or a session opening or closing: the poller follows closely again (its idle backoff ends).
    wakePoller();
  }
  try {
    const argv = tmuxArgv(args);
    return await execTmux(socket ? ['-L', socket, ...argv] : argv);
  } finally {
    if (writes) changedTmux();
  }
}

/** Forgets every reading of tmux kept between calls (tests start from none). */
export function __resetForTests(): void {
  changedTmux();
}

const forgetters: (() => void)[] = [];

/** Registers what a reader keeps of tmux between calls (the shared pane list, the last captures): forgotten whenever something changes tmux. */
export function onTmuxChanged(forget: () => void): void {
  forgetters.push(forget);
}

/** Something changed tmux: every reading of it kept (a pass's, and each registered with onTmuxChanged) is out of date. */
function changedTmux(): void {
  invalidatePassSnapshot();
  for (const forget of forgetters) forget();
}

/** tmux with `input` on its stdin (load-buffer -): a write. */
export async function tmuxWithInput(args: string[], input: string): Promise<void> {
  changedTmux();
  await runProgram('tmux', tmuxArgv(args), { input });
}

// Which tmux server a session is on: the one its record names (null for the
// default server, where sessions opened before TMUX_SOCKET live), or
// TMUX_SOCKET for a session not recorded yet (one being opened now). Set
// once at start-up from the registry (main.ts); unset, everything runs on
// the default server.
export type SocketLookup = (name: string) => Promise<string | null>;
let socketLookup: SocketLookup = async () => null;

export function useSessionSockets(lookup: SocketLookup): void {
  socketLookup = lookup;
}

/** The server the session `name` is on (null: the default one). */
export function serverOf(name: string): Promise<string | null> {
  return socketLookup(name);
}

/** The servers this install's sessions can be on: the default one (older sessions) and its own. */
export function servers(): (string | null)[] {
  return [null, TMUX_SOCKET];
}

/** Of servers(), its own and those a session of `recorded` is on. */
export async function serversOf(recorded: ReadonlySet<string>): Promise<(string | null)[]> {
  const on = new Set<string | null>([TMUX_SOCKET]);
  for (const name of recorded) {
    if (on.has(null)) break;
    on.add(await serverOf(name));
  }
  return servers().filter((socket) => on.has(socket));
}

export async function tmuxFor(name: string, args: TmuxArg[]): Promise<string> {
  return tmux(args, await serverOf(name));
}

export class TmuxError extends Error {}

export const NO_SUCH_SESSION_RE = /^can't find session: /m;

export function tmuxStderr(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  return typeof stderr === 'string' ? stderr : '';
}
