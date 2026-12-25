// Reading a pane's screen (capture-pane) for the tmux multiplexer (ADR
// 0079): once per view in a poll pass, and not again while tmux's list says
// the screen can't have changed (captureIfChanged).
import { PANE_REUSE_MAX_MS } from '../../config.js';
import { oncePerPass } from '../../host-load/pass-snapshot.js';
import { panesNow } from './panes.js';
import { onTmuxChanged, serverOf, tmux, tmuxFor } from './run.js';

export type CapturePaneOpts = {
  // ANSI escape codes for color/attributes, for the frontend's read-only
  // terminal view to render. Plain text without this (the default) is what
  // the human-in-the-loop detection uses internally — it only ever reads
  // text, never renders it.
  ansi?: boolean;
  // How many lines of scrollback to reach back into, beyond the currently
  // visible screen. Omitted = just the current screen (tmux's default
  // capture-pane behavior) — matches the pane's actual rendered size,
  // never resizes it.
  history?: number;
  // Read over and over (a terminal view's beat): outside a poll pass too,
  // an unchanged screen is answered from the last capture (captureIfChanged).
  polled?: boolean;
};

// Exported separately from the tmux() call itself so the exact argv this
// builds can be unit-tested without spawning a real tmux process.
export function buildCapturePaneArgs(target: string, opts?: CapturePaneOpts): string[] {
  const args = ['capture-pane', '-p', '-t', target];
  if (opts?.ansi) args.push('-e');
  if (opts?.history !== undefined) args.push('-S', `-${opts.history}`);
  return args;
}

// How long, within a poll pass, one capture of a pane answers every step
// that asks for the same view: the steps of one session's look follow each
// other within milliseconds, and several read the same screen.
const SHARED_CAPTURE_MS = 250;

export async function capturePane(target: string, opts?: CapturePaneOpts): Promise<string> {
  const args = buildCapturePaneArgs(target, opts);
  return oncePerPass(`capture:${args.join('\0')}`, () => captureIfChanged(target, args), SHARED_CAPTURE_MS)
    ?? (opts?.polled ? captureIfChanged(target, args) : tmuxFor(target, args));
}

// The last capture of each view of a pane (by server and argv), with when it
// started and the pane as tmux listed it then; cleared whenever something
// changes tmux. At most LAST_CAPTURES_KEPT, the oldest dropped first.
type LastCapture = { text: string; startedAt: number; activity: number; look: string };
const lastCaptures = new Map<string, LastCapture>();
onTmuxChanged(() => lastCaptures.clear());
const LAST_CAPTURES_KEPT = 200;

/**
 * A capture of the pane, or the last one when tmux's list says the screen
 * can't have changed since (Q-T1063: a poll round captured every replying
 * pane, and every terminal view captured its pane every beat, whatever
 * changed): its look (size, full-screen view, history, cursor) is the same,
 * and its window's last output (whole seconds) the same and from a second
 * before that capture started (output later in that second has the same
 * stamp, so it is captured again). A pane tmux doesn't list with all of
 * that is captured as before; an unchanged one again after PANE_REUSE_MAX_MS.
 */
async function captureIfChanged(target: string, args: string[]): Promise<string> {
  const socket = await serverOf(target);
  const pane = (await panesNow(socket).catch(() => null))?.get(target);
  const key = `${socket ?? ''}\0${args.join('\0')}`;
  const last = lastCaptures.get(key);
  const now = Date.now();
  if (last && pane?.look === last.look && pane.activity === last.activity
    && last.activity < Math.floor(last.startedAt / 1000) && now - last.startedAt < PANE_REUSE_MAX_MS) return last.text;
  const text = await tmux(args, socket);
  lastCaptures.delete(key);
  if (pane?.look && typeof pane.activity === 'number') {
    lastCaptures.set(key, { text, startedAt: now, activity: pane.activity, look: pane.look });
    if (lastCaptures.size > LAST_CAPTURES_KEPT) lastCaptures.delete(lastCaptures.keys().next().value!);
  }
  return text;
}
