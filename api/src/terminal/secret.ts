import { hostPlatform } from '../host-platform/index.js';
import { watching } from '../streams/pane-stream.js';
import * as registry from '../registry/index.js';
import * as multiplexer from '../multiplexer/index.js';
import type { ManagedSession } from '../records/types.js';
import { isTerminalSession } from './session.js';

// Whether a terminal session's pane is asking for a password
// (`terminalSecret`, the DTO's `terminal.secret`; docs/specs/terminal-session.md
// 「密碼遮罩」): the app's composer then hides what is typed. Read from the
// pane's tty, not from the screen's text: a program reading a password
// turns echo off and keeps the line discipline's line editing on (sudo,
// ssh, passwd, `read -s`), while a full-screen program (vim, less, top)
// and a shell's own line editor (zsh's ZLE) turn line editing off too.
// A program that reads keys itself and draws its own mask isn't seen.
//
// Cost: one `stty -a` per pass for each live terminal session someone is
// watching (streams/pane-stream.ts has a stream on it), nothing otherwise — the
// mask only matters while the composer is on screen. When nobody watches,
// the last value stays (a stale "asking" is the safe side).

export type TtyModes = { echo: boolean; icanon: boolean };

/**
 * The echo and icanon flags of `stty -a` as BSD (macOS: `lflags: icanon …
 * -echo …`) or GNU coreutils (Linux: `isig icanon … -echo …`) print it;
 * null when either is missing.
 */
export function parseTtyModes(sttyOutput: string): TtyModes | null {
  const flags = new Set(sttyOutput.split(/[\s;:]+/).filter(Boolean));
  const flag = (name: string): boolean | null => (flags.has(name) ? true : flags.has(`-${name}`) ? false : null);
  const echo = flag('echo');
  const icanon = flag('icanon');
  return echo === null || icanon === null ? null : { echo, icanon };
}

/** Asking for a password: echo off and line editing on. */
export function isAskingForSecret(modes: TtyModes | null): boolean {
  return !!modes && !modes.echo && modes.icanon;
}

export async function readPaneSecret(tmuxName: string): Promise<boolean> {
  const tty = await multiplexer.terminalDevice(tmuxName);
  if (!tty) return false;
  const settings = await hostPlatform().terminals.read(tty);
  return isAskingForSecret(settings === null ? null : parseTtyModes(settings));
}

export async function refreshTerminalSecret(session: ManagedSession): Promise<void> {
  if (!isTerminalSession(session)) return;
  let secret: boolean;
  if (session.status === 'dead') secret = false;
  else if (!watching(session.tmuxName)) return;
  else secret = await readPaneSecret(session.tmuxName);
  if ((session.terminalSecret ?? false) === secret) return;
  await registry.updateSession(session.id, { terminalSecret: secret });
}
