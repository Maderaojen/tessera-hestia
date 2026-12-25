// What tmux says of a session's pane (the tmux multiplexer, ADR 0079): one
// list-panes per server for every session (a poll pass's, or one shared
// for a moment), its size, tty, id, last output, foreground command and
// folder, and every pane's root pid. Run through run.ts.
import { PANE_STATE_SHARE_MS } from '../../config.js';
import { oncePerPass, sharedReading } from '../../host-load/pass-snapshot.js';
import { hostPlatform } from '../../host-platform/index.js';
import { onTmuxChanged, serverOf, servers, tmux, tmuxFor } from './run.js';

// tty: the pane's terminal device (#{pane_tty}, e.g. /dev/ttys004), null when tmux gives none.
// paneId: tmux's id for the pane (`%3`), and activity: when its window
// last had output (#{window_activity}, whole seconds), when the reading had
// them (a poll pass's list-panes does, a single display-message doesn't).
// size and look: the pane's size and what else tells its screen changed
// without output (its id, size, full-screen view, history length, cursor),
// when the reading had them (a list-panes does).
export type PaneReading = { panePid: number | null; tty: string | null; reported: string; paneId?: string | null; activity?: number | null; size?: PaneSize | null; look?: string | null };

// What list-panes says of each pane: flags first, to pick the active pane of
// the active window, as `-t <session>` does; then the same fields as
// readPane's display-message, the session's name before the command (which
// may hold spaces). The tty is a /dev path (no spaces), `-` standing in for
// none; the pane's id (`%3`), the window's last output (seconds) and the
// screen's look (size, full-screen view, history length, cursor) have none either.
const PANES_FORMAT = '#{window_active}#{pane_active} #{pane_pid} #{?pane_tty,#{pane_tty},-} #{pane_id} #{window_activity} #{pane_width}x#{pane_height},#{alternate_on},#{history_size},#{cursor_x},#{cursor_y} #{session_name} #{pane_current_command}';
const PANES_LINE = /^11 (\d*) (\S+) (\S+) (\d*) (?:((\d+)x(\d+),([01]),\d+,\d+,\d+) )?(\S+) (.*)$/;

/** Every session's active pane on a server: its root pid, tmux's name for its foreground command, and its screen's size and look. */
async function activePanes(socket: string | null): Promise<Map<string, PaneReading>> {
  const out = await tmux(['list-panes', '-a', '-F', PANES_FORMAT], socket);
  const panes = new Map<string, PaneReading>();
  for (const line of out.split('\n')) {
    const match = PANES_LINE.exec(line);
    if (!match) continue;
    const activity = Number(match[4] || NaN);
    const paneId = /^%\d+$/.test(match[3]!) ? match[3]! : null;
    panes.set(match[9]!, {
      ...paneReading(match[1]!, match[2]!, match[10]!),
      paneId,
      activity: Number.isSafeInteger(activity) && activity > 0 ? activity : null,
      size: match[5] ? { cols: Number(match[6]), rows: Number(match[7]), alternate: match[8] === '1' } : null,
      look: match[5] ? `${paneId ?? '-'} ${match[5]}` : null,
    });
  }
  return panes;
}

// The pane list shared by every reader asking within PANE_STATE_SHARE_MS,
// one per server: the poll pass and the terminal views on their own beats
// (Q-T1063, Q-T1268: each listed the panes on its own, about 150
// list-panes a minute with one view open).
const sharedPanes = new Map<string, ReturnType<typeof sharedReading<Map<string, PaneReading>>>>();
onTmuxChanged(() => { for (const shared of sharedPanes.values()) shared.forget(); });

function sharedPanesOf(socket: string | null): Promise<Map<string, PaneReading>> {
  const key = socket ?? '';
  let shared = sharedPanes.get(key);
  if (!shared) {
    shared = sharedReading(() => activePanes(socket), PANE_STATE_SHARE_MS);
    sharedPanes.set(key, shared);
  }
  return shared.get();
}

/**
 * In a poll pass, every pane on a server as the pass lists it: taken once
 * for the pass, from the list shared with the terminal views; outside a
 * pass, null (the caller reads its one pane live).
 */
export function passPanes(socket: string | null): Promise<Map<string, PaneReading>> | null {
  return oncePerPass(`panes:${socket ?? ''}`, () => sharedPanesOf(socket));
}

/**
 * Every pane on a server as tmux lists it now: in a poll pass the pass's
 * one list-panes; outside one, the one shared for a moment (sharedPanes).
 * For readers that read a pane over and over (the terminal views): one
 * list-panes for all of them, rather than one display-message each.
 */
export function panesNow(socket: string | null): Promise<Map<string, PaneReading>> {
  return passPanes(socket) ?? sharedPanesOf(socket);
}

/**
 * Every pane's root pid on the servers this install uses, with its tmux
 * session's name: what a program on the host runs under (host status maps
 * its top programs to sessions by it). One list-panes a server; a server
 * not running has none.
 */
export async function paneRootPids(): Promise<Map<number, string>> {
  const roots = new Map<number, string>();
  for (const socket of servers()) {
    let out: string;
    try {
      out = await tmux(['list-panes', '-a', '-F', '#{pane_pid} #{session_name}'], socket);
    } catch {
      continue;
    }
    for (const line of out.split('\n')) {
      const match = /^(\d+) (\S+)$/.exec(line.trim());
      if (match) roots.set(Number(match[1]), match[2]!);
    }
  }
  return roots;
}

// tmux's `window-size latest` (its own default) resizes a pane to match
// whatever terminal last attached to it — so the size we asked for at
// `new-session` time is only ever a starting point, not something that
// stays true. Anything rendering pane content (the xterm.js viewer) needs
// to ask for the *current* real size every time, not assume a fixed one.
// `alternate`: the program in it draws a full-screen view (the terminal's
// alternate screen, `#{alternate_on}`): tmux keeps no history of it, so
// going back means asking the program itself (pane-scroll.ts).
export type PaneSize = { cols: number; rows: number; alternate: boolean };

export async function getPaneSize(target: string): Promise<PaneSize | null> {
  // From the list shared by every pane read now (panesNow): the terminal
  // views ask every beat. A pane it doesn't list is asked on its own.
  const socket = await serverOf(target);
  const listed = (await panesNow(socket).catch(() => null))?.get(target)?.size;
  if (listed) return listed;
  let out: string;
  try {
    out = await tmux(['display-message', '-p', '-t', target, '#{pane_width}x#{pane_height} #{alternate_on}'], socket);
  } catch {
    return null; // pane gone
  }
  const match = /^(\d+)x(\d+)(?: ([01]))?/.exec(out.trim());
  if (!match) return null;
  return { cols: Number(match[1]), rows: Number(match[2]), alternate: match[3] === '1' };
}

// The foreground process's own command name in this pane, as tmux itself
// tracks it — "claude", "codex", "agy", or a shell name like "bash"/
// "zsh" if the CLI has exited (crashed, or the user typed `exit`/Ctrl+D
// themselves) and control fell back to the shell underneath it. This is
// how polling/index.ts's periodic reconcile-style check tells a still-alive CLI
// apart from a pane that's silently reverted to a plain shell — nothing
// in our own bookkeeping (session.provider/status) would otherwise catch
// that on its own, since it's set once at launch and never re-verified
// against reality. A CLI started through a wrapper (npm's `node` for
// Codex) reports the wrapper's name here instead; getPaneLiveness resolves
// that through the process tree.
export async function getPaneCurrentCommand(target: string): Promise<string | null> {
  const pane = await readPane(target).catch(() => null); // null: pane gone
  return pane && await foregroundCommand(pane);
}

// The pane's root pid (null when tmux reports no usable one) and tmux's
// own name for its foreground command, in one display-message. Throws when
// the pane is gone.
export async function readPane(target: string): Promise<PaneReading> {
  // In a poll pass, every session's pane from one list-panes per server.
  const socket = await serverOf(target);
  const known = await passPanes(socket)?.catch(() => null);
  const pane = known?.get(target);
  if (pane) return pane;
  // pid first, then a space: tmux prints a tab as `_` when the API runs
  // without a UTF-8 locale (a launchd service has no LANG), and the
  // command's name may itself hold spaces.
  const out = await tmux(['display-message', '-p', '-t', target, '#{pane_pid} #{?pane_tty,#{pane_tty},-} #{pane_current_command}'], socket);
  const match = /^(\d*) (\S+) (.*)$/.exec(out.replace(/\n$/, ''));
  return paneReading(match?.[1] ?? '', match?.[2] ?? '-', match?.[3] ?? '');
}

function paneReading(pid: string, tty: string, reported: string): PaneReading {
  const panePid = Number(pid || NaN);
  return { panePid: Number.isSafeInteger(panePid) && panePid > 0 ? panePid : null, tty: tty.startsWith('/dev/') ? tty : null, reported: reported.trim() };
}

/**
 * The terminal device of a session's pane (#{pane_tty}), from the poll
 * pass's one list-panes; null when the pane is gone or has none.
 */
export async function getPaneTty(target: string): Promise<string | null> {
  const pane = await readPane(target).catch(() => null);
  return pane?.tty ?? null;
}

/**
 * The session's pane's id (`%3`), as a CLI inside names its pane; null when
 * the pane is gone. In a poll pass, from its one list-panes (every
 * session's /resume check asked tmux on its own: about 130 processes a
 * minute on a host with a dozen sessions, 2026-12-08).
 */
export async function getPaneId(target: string): Promise<string | null> {
  try {
    const socket = await serverOf(target);
    const known = (await passPanes(socket)?.catch(() => null))?.get(target)?.paneId;
    if (known) return known;
    const out = (await tmux(['display-message', '-p', '-t', target, '#{pane_id}'], socket)).trim();
    return /^%\d+$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

/**
 * When the session's window last had output (tmux's #{window_activity},
 * whole seconds since the epoch), from a poll pass's one list-panes; null
 * outside a pass or when tmux didn't say: a reader that would capture the
 * pane only to find it as it was can skip the capture.
 */
export async function getPaneActivity(target: string): Promise<number | null> {
  const socket = await serverOf(target);
  const known = await passPanes(socket)?.catch(() => null);
  return known?.get(target)?.activity ?? null;
}

export async function foregroundCommand(pane: { panePid: number | null; reported: string }): Promise<string | null> {
  if (!pane.reported) return null;
  // tmux's own name for it differs by platform (macOS: the executable
  // file's name); the platform puts it the way Linux's tmux does.
  return await hostPlatform().processes.paneCommand(pane.reported, pane.panePid);
}

export async function getPaneCurrentPath(target: string): Promise<string | null> {
  try {
    const out = await tmuxFor(target, ['display-message', '-p', '-t', target, '#{pane_current_path}']);
    return out.trim() || null;
  } catch {
    return null;
  }
}
