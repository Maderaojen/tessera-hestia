// The login-shell context a session's pane was provisioned with (the tmux
// multiplexer, ADR 0079): its shell and environment as tmux holds them, read
// as data, for checking whether a command is on that shell's PATH.
import path from 'node:path';
import { childEnv } from '../../programs/child-env.js';
import { execTmux, serverOf, tmuxArgv } from './run.js';

export type CommandShellContext = { shell: string; env: NodeJS.ProcessEnv };

/** Decode tmux's Bourne-shell output as data, never by executing it. */
export function parseTmuxEnvironment(text: string): Map<string, string | null> | null {
  const values = new Map<string, string | null>();
  const entry = /(?:unset ([A-Za-z_][A-Za-z0-9_]*);|([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\[\s\S])*)"; export \2;)\n/gy;
  let offset = 0;
  while (offset < text.length) {
    entry.lastIndex = offset;
    const match = entry.exec(text);
    if (!match) return null;
    if (match[1]) values.set(match[1], null);
    else values.set(match[2]!, match[3]!.replace(/\\([\s\S])/g, '$1'));
    offset = entry.lastIndex;
  }
  return values;
}

/**
 * The session's provisioned login-shell context, not a snapshot of exports
 * or functions changed by a human in an already-running shell. Custom
 * commands/shells cannot be reproduced reliably and deliberately fail open.
 */
export async function getCommandShellContext(target: string, signal: AbortSignal): Promise<CommandShellContext | null> {
  try {
    const socket = await serverOf(target);
    if (signal.aborted) return null;
    const run = (args: string[]) => execTmux(socket ? ['-L', socket, ...tmuxArgv(args)] : tmuxArgv(args), {
      signal, maxBuffer: 256 * 1024,
    });
    const session = `=${target}:`;
    const [shellText, command, paneText, terminal, globalText, sessionText] = await Promise.all([
      run(['show-options', '-Av', '-t', session, 'default-shell']),
      run(['show-options', '-Av', '-t', session, 'default-command']),
      run(['display-message', '-p', '-t', session, '#{pane_start_command}\n#{pane_id}\n#{socket_path}\n#{pid}\n#{session_id}']),
      run(['show-options', '-sv', 'default-terminal']),
      run(['show-environment', '-gs']),
      run(['show-environment', '-s', '-t', session]),
    ]);
    const shell = shellText.trim();
    const fields = paneText.split('\n');
    if (fields.length !== 6) return null;
    const [paneCommand, paneId, socketPath, serverPid, sessionId, trailing] = fields;
    if (trailing !== '' || !paneId || !socketPath || !/^\d+$/.test(serverPid ?? '') || !/^\$\d+$/.test(sessionId ?? '')) return null;
    if (!path.isAbsolute(shell) || !['bash', 'zsh', 'sh', 'dash'].includes(path.basename(shell)) || command.trim() || paneCommand?.trim()) return null;
    const global = parseTmuxEnvironment(globalText);
    const local = parseTmuxEnvironment(sessionText);
    if (!global || !local) return null;
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of [...global, ...local]) {
      if (value === null) delete env[key];
      else env[key] = value;
    }
    env.SHELL = shell;
    env.TERM = terminal.trim();
    env.TMUX_PANE = paneId;
    env.TMUX = `${socketPath},${serverPid},${sessionId!.slice(1)}`;
    return { shell, env: childEnv(env) };
  } catch {
    return null;
  }
}
