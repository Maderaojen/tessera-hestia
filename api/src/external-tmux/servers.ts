import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { childEnv } from '../programs/child-env.js';
import { runProgram } from '../programs/run-program.js';
import { NO_SERVER_RE } from '../env/tmux-words.js';

const TMUX_TIMEOUT_MS = 3_000;

// The tmux servers of this user that Hestia didn't start: every socket in
// tmux's own socket folder (`$TMUX_TMPDIR`, else /tmp, then `tmux-<uid>`),
// except Hestia's. A request names a server only by its socket's name; the
// path is always rebuilt here, so no client can point a tmux command at a
// socket of its choosing.

// The names tmux gives a socket with -L, and the default one's.
const SERVER_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Whether a server is one of Hestia's: this install's own (`ownSocket`),
 * or any whose name starts with "hestia" — another install's (production
 * beside dev: `hestia`, `hestia-dev`), probes and tests. A Hestia started
 * with a HESTIA_TMUX_SOCKET of another shape is only known to itself.
 */
export function isHestiaServer(name: string, ownSocket: string): boolean {
  return name === ownSocket || name.toLowerCase().startsWith('hestia');
}

export function isServerName(name: string): boolean {
  return SERVER_NAME.test(name) && name !== '.' && name !== '..';
}

/** tmux's socket folder for this user, as tmux itself picks it. */
export function socketDir(env: Readonly<Record<string, string | undefined>>, uid: number): string {
  const base = env.TMUX_TMPDIR?.trim();
  return path.join(base && path.isAbsolute(base) ? base : '/tmp', `tmux-${uid}`);
}

export type ExternalServer = { name: string; socketPath: string };

type ServerOpts = { dir: string; uid: number; ownSocket: string };

async function ownSocketAt(file: string, uid: number): Promise<boolean> {
  try {
    const info = await lstat(file);
    return info.isSocket() && info.uid === uid;
  } catch {
    return false;
  }
}

/** The socket folder's servers that aren't Hestia's (some may not be running). */
export async function listServers({ dir, uid, ownSocket }: ServerOpts): Promise<ExternalServer[]> {
  let names: string[];
  try { names = await readdir(dir); } catch { return []; }
  const servers: ExternalServer[] = [];
  for (const name of names.sort()) {
    if (!isServerName(name) || isHestiaServer(name, ownSocket)) continue;
    const socketPath = path.join(dir, name);
    if (await ownSocketAt(socketPath, uid)) servers.push({ name, socketPath });
  }
  return servers;
}

/** One server by name, under the same rules; null when it isn't one of them. */
export async function resolveServer(name: string, opts: ServerOpts): Promise<ExternalServer | null> {
  if (!isServerName(name) || isHestiaServer(name, opts.ownSocket)) return null;
  const socketPath = path.join(opts.dir, name);
  return (await ownSocketAt(socketPath, opts.uid)) ? { name, socketPath } : null;
}

/** The folder as tmux reports it (macOS: /tmp is /private/tmp). */
export async function displayDir(dir: string): Promise<string> {
  return realpath(dir).catch(() => dir);
}

export class NoServerError extends Error {}

/**
 * Runs tmux against one socket (-S), never the one $TMUX points at: the
 * API's environment is used without TMUX/TMUX_PANE and without its secrets.
 * Throws NoServerError when no server answers there.
 */
export type ExternalTmuxRun = (socketPath: string, args: readonly string[]) => Promise<string>;

export const runExternalTmux: ExternalTmuxRun = async (socketPath, args) => {
  const env = childEnv();
  delete env.TMUX;
  delete env.TMUX_PANE;
  try {
    const { stdout } = await runProgram('tmux', ['-S', socketPath, ...args], { env, timeoutMs: TMUX_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '');
    if (NO_SERVER_RE.test(stderr)) throw new NoServerError(stderr.trim());
    throw error;
  }
};
