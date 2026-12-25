// A tmux session's life for the tmux multiplexer (ADR 0079): opening one
// (on this install's own server, started the platform's way), whether it is
// there, restarting its pane, ending it, listing this install's sessions,
// and clearing the API's secrets from the servers it uses. Run through run.ts.
import path from 'node:path';
import { scrubTmuxServerEnv } from '../../programs/child-env.js';
import { PANE_COLS, PANE_ROWS, SESSION_PREFIX, TMUX_SOCKET } from '../../config.js';
import { hostPlatform } from '../../host-platform/index.js';
import { runProgram } from '../../programs/run-program.js';
import { UUID_SHAPE } from '../../records/ids.js';
import { passPanes } from './panes.js';
import { NO_SERVER_RE } from '../../env/tmux-words.js';
import { NO_SUCH_SESSION_RE, serverOf, servers, serversOf, THEN, tmux, tmuxArgv, tmuxFor, tmuxStderr, type TmuxArg } from './run.js';

export type TmuxPresence = 'present' | 'gone' | 'unknown';

/**
 * Inside a poll pass: whether the pass's one list-panes of the session's
 * server lists it, so a look at a session that is there starts no tmux of
 * its own. Not listed (or outside a pass) says nothing: the caller asks
 * tmux, which alone can say a session is gone.
 */
async function listedInPass(name: string): Promise<boolean> {
  const socket = await serverOf(name);
  const panes = await passPanes(socket)?.catch(() => null);
  return panes?.has(name) ?? false;
}

/**
 * Whether this exact tmux session exists ('=' turns off tmux's prefix
 * matching). 'gone' only when tmux itself says so — no such session, or no
 * server at all; any other failure (tmux missing, a timeout) is 'unknown',
 * which callers must not treat as gone. `fresh`: has-session itself, not
 * the poll pass's list-panes.
 */
export async function sessionPresence(name: string, options: { fresh?: boolean } = {}): Promise<TmuxPresence> {
  if (!options.fresh && await listedInPass(name)) return 'present';
  try {
    await tmuxFor(name, ['has-session', '-t', `=${name}`]);
    return 'present';
  } catch (error) {
    const stderr = tmuxStderr(error);
    return NO_SUCH_SESSION_RE.test(stderr) || NO_SERVER_RE.test(stderr) ? 'gone' : 'unknown';
  }
}

/**
 * Whether a tmux server is up at all — this install's own unless another
 * `socket` is named (null: the default server); null when tmux can't tell.
 * The own server outlives its last session (newSession's exit-empty), so
 * it being gone means it was ended or lost, never that its sessions exited.
 */
export async function serverRunning(socket: string | null = TMUX_SOCKET): Promise<boolean | null> {
  try {
    await tmux(['list-sessions', '-F', '#{session_name}'], socket);
    return true;
  } catch (error) {
    return NO_SERVER_RE.test(tmuxStderr(error)) ? false : null;
  }
}

export async function sessionExists(name: string): Promise<boolean> {
  if (await listedInPass(name)) return true;
  try {
    await tmuxFor(name, ['has-session', '-t', name]);
    return true;
  } catch {
    return false;
  }
}

// `env`: variables set on the tmux session itself (`-e`, tmux 3.0+), so
// every CLI started in it sees them — also one relaunched later in the
// same tmux.
// On this install's own server, the same command also keeps the server
// running once its last session ends (`exit-empty off`, tmux 2.7+): a
// session whose shell exits is then told apart from a server that was
// ended or lost (serverRunning; services/sessions.ts reconcileWithTmux).
// The user's default server is left as it is.
export async function newSession(name: string, cwd: string, env: Record<string, string> = {}): Promise<void> {
  const vars = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const socket = await serverOf(name);
  const keepServer: TmuxArg[] = socket ? [THEN, 'set-option', '-s', 'exit-empty', 'off'] : [];
  const args: TmuxArg[] = [
    'new-session', '-d', '-s', name, '-c', cwd, ...vars, '-x', String(PANE_COLS), '-y', String(PANE_ROWS), ...keepServer,
  ];
  // The session that starts this install's own server starts it the
  // platform's way (host-platform/: a systemd scope on Linux), so
  // restarting or stopping the service never takes the tmux, and every CLI
  // in it, along.
  if (socket && await serverAbsent(socket)) {
    const detached = await hostPlatform().tmuxServer.detached(['tmux', '-L', socket, ...tmuxArgv(args)], `Hestia tmux server (-L ${socket})`);
    if (detached) {
      await runProgram(detached[0]!, detached.slice(1));
      return;
    }
  }
  await tmux(args, socket);
}

async function serverAbsent(socket: string): Promise<boolean> {
  try {
    await tmux(['list-sessions', '-F', '#{session_name}'], socket);
    return false;
  } catch (error) {
    return NO_SERVER_RE.test(tmuxStderr(error));
  }
}

// Kills whatever is running in the session's pane and starts a fresh shell
// in `cwd`, keeping the tmux session itself. Only ever run after the user
// explicitly agreed to force-close a CLI that wouldn't /exit.
export async function respawnPane(target: string, cwd: string): Promise<void> {
  await tmuxFor(target, ['respawn-pane', '-k', '-t', target, '-c', cwd]);
}

export async function killSession(name: string): Promise<void> {
  try {
    await tmuxFor(name, ['kill-session', '-t', name]);
  } catch {
    // already gone — fine, this is best-effort cleanup.
  }
}

/**
 * Whether a tmux session name is one this install gives its sessions:
 * `${prefix}${uuid}` exactly. A longer prefix of another install on the
 * same machine (`hestia-` vs `hestia-dev-`) doesn't match,
 * since what follows ours must be the whole id.
 */
export function isOwnTmuxName(name: string, prefix: string = SESSION_PREFIX): boolean {
  return name.startsWith(prefix) && UUID_SHAPE.test(name.slice(prefix.length));
}

// Lists every tmux session this tool manages: named with this install's
// prefix, or one of `alsoOwned` (the names the registry already records,
// so a session created under an earlier prefix still counts as running).
// Used to self-heal the registry against reality (a session killed
// outside this tool, a machine reboot that dropped the tmux server, ...).
export async function listManagedSessionNames(alsoOwned: ReadonlySet<string> = new Set()): Promise<string[]> {
  const names = new Set<string>();
  // This install's own server, and the default one while a recorded session
  // is on it: older sessions stay there until they end (Q-T1063: listing it
  // every poll pass when none is was a tmux a pass for nothing).
  for (const socket of await serversOf(alsoOwned)) {
    let listed: Iterable<string>;
    try {
      // In a poll pass, from the pass's one list-panes (every session has
      // its one active pane), which the pass's other looks then share.
      const panes = passPanes(socket);
      listed = panes ? (await panes).keys() : (await tmux(['list-sessions', '-F', '#{session_name}'], socket)).split('\n');
    } catch (error) {
      if (NO_SERVER_RE.test(tmuxStderr(error))) continue; // that server isn't running
      // Anything else says nothing about which sessions exist; reporting none
      // would end every one of them.
      throw error;
    }
    for (const line of listed) {
      const name = line.trim();
      if (name && (isOwnTmuxName(name) || alsoOwned.has(name))) names.add(name);
    }
  }
  return [...names];
}

/** One of this install's own tmux sessions (its prefix and an id), with when it began, what its pane runs and the server it is on. */
export type OwnTmuxSession = { name: string; createdAt: number; command: string; socket: string };

// For the upkeep extension's clean-up of sessions nobody records: only
// names with this install's prefix and an id, and only on this install's
// own server (TMUX_SOCKET). Not the user's default server: a session there
// with the same prefix may be another backend's (one with its own state
// directory, or an older install's), which this backend's records can't
// speak for; its own older sessions there end with their shells.
export async function listOwnSessions(): Promise<OwnTmuxSession[]> {
  const socket = TMUX_SOCKET;
  let out: string;
  try {
    out = await tmux(['list-sessions', '-F', '#{session_created} #{session_name} #{pane_current_command}'], socket);
  } catch (error) {
    if (NO_SERVER_RE.test(tmuxStderr(error))) return [];
    throw error;
  }
  const sessions: OwnTmuxSession[] = [];
  for (const line of out.split('\n')) {
    const match = /^(\d+) (\S+) (.*)$/.exec(line);
    if (!match || !isOwnTmuxName(match[2]!)) continue;
    sessions.push({ name: match[2]!, createdAt: Number(match[1]) * 1000, command: path.basename(match[3]!.trim().replace(/^-/, '')), socket });
  }
  return sessions;
}

/**
 * Ends one session on the server it was listed on (listOwnSessions), by
 * its exact name (`=name`: never another one tmux would match by prefix).
 * Not killSession, which finds the server from the records: a session no
 * record names would be looked for on another server.
 */
export async function killSessionOn(name: string, socket: string): Promise<void> {
  await tmux(['kill-session', '-t', `=${name}`], socket);
}

/** Clear the API's secrets from the already-running tmux servers this install uses. */
export async function scrubServerSecretEnv(): Promise<void> {
  for (const socket of servers()) {
    await scrubTmuxServerEnv((args) => tmux(args, socket), socket ?? 'default');
  }
}
