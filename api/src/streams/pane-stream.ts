import { PANE_CAPTURE_SLOW_MS, PANE_CAPTURE_TIMEOUT_MS, PANE_REUSE_MAX_MS, PANE_STREAM_INTERVAL_MS } from '../config.js';
import * as multiplexer from '../multiplexer/index.js';
import { wakePoller } from '../host-load/poll-cadence.js';
import type { ScreenEvent, ScreenReadOptions } from '../multiplexer/index.js';
import type { PaneStatusCode, PaneStreamStatus } from '../contract/terminal.js';

// `alternate`: the CLI is in its full-screen view (tmux.getPaneSize).
// A status: the host is slow to capture the pane, or caught up again
// (contract/terminal.ts PaneStreamStatus; sent on only to a client that
// asked, routes/pane.ts).
export type PaneFrame = { content: string; cols: number; rows: number; alternate: boolean; capturedAt: string };
export type PaneUpdate = PaneFrame | { error: string } | PaneStreamStatus;

type Listener = (update: PaneUpdate) => void;

type Loop = {
  // The beat: every PANE_STREAM_INTERVAL_MS while the screen is polled;
  // none while the multiplexer tells of its changes (`followed`).
  interval: NodeJS.Timeout | undefined;
  // Following the screen's changes (ADR 0111): the stop of the
  // multiplexer's watchScreen (null: it can't), whether it tells of them
  // now, a capture the next change is due at (`soon`), one asked for while
  // a capture ran (`again`), when the last capture started, and the
  // capture PANE_REUSE_MAX_MS after the last that makes up for a change missed.
  unwatch: (() => void) | null;
  followed: boolean;
  soon: NodeJS.Timeout | undefined;
  again: boolean;
  tickStartedAt: number;
  refresh: NodeJS.Timeout | undefined;
  listeners: Set<Listener>;
  lastContent: string | null;
  lastSize: string | null; // "colsxrows alternate", so a resize alone (no text change) still counts as an update
  // When the last successful capture landed, changed or not: lastContent
  // is the pane as of then (see recentAnsiCapture).
  lastCapturedAt: number;
  ansi: boolean;
  tmuxName: string;
  stopped: boolean;
  // A capture is running: the beat starts no other (on a busy host they
  // would pile up, each a tmux process, and make it busier).
  capturing: boolean;
  // What watchers were last told about the pace: null while captures land.
  waiting: PaneStatusCode | null;
  tick: () => Promise<void>;
};

class CaptureTimeout extends Error {}

/** `work`, or a CaptureTimeout once it has run `ms` (the work itself left to finish). */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CaptureTimeout()), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// One capture loop per (tmuxName, opts) combination, shared by
// every subscriber watching that exact view — several frontend tabs
// watching the same session never each spin up their own `tmux
// capture-pane` polling. A loop starts on the first subscriber and stops
// itself the moment the last one unsubscribes. Where the multiplexer can
// tell when the screen changed (watchScreen, tmux's control mode, ADR
// 0111), the loop captures on its word instead of every beat: at once
// after a quiet spell, then at most once a beat (the same pace as polling,
// so typing echoes as fast); and polls again whenever it says it can't.
const loops = new Map<string, Loop>();

// Panes nobody should capture for now (holdPane): tmuxName → how many holds.
const held = new Map<string, number>();

function keyFor(tmuxName: string, opts: ScreenReadOptions): string {
  return `${tmuxName}:${opts.ansi ? 1 : 0}:${opts.history ?? 'screen'}`;
}

// Returns an unsubscribe function. `onUpdate` fires once immediately with
// the current snapshot (or the first captured one, shortly after), then
// again only when the captured content actually changes.
export function subscribe(tmuxName: string, opts: ScreenReadOptions, onUpdate: Listener): () => void {
  const key = keyFor(tmuxName, opts);
  let loop = loops.get(key);

  if (!loop) {
    const newLoop: Loop = {
      interval: undefined,
      unwatch: null,
      followed: false,
      soon: undefined,
      again: false,
      tickStartedAt: 0,
      refresh: undefined,
      listeners: new Set(),
      lastContent: null,
      lastSize: null,
      lastCapturedAt: 0,
      ansi: !!opts.ansi,
      tmuxName,
      stopped: false,
      capturing: false,
      waiting: null,
      tick: async () => {},
    };
    const tell = (update: PaneUpdate) => {
      for (const listener of newLoop.listeners) listener(update);
    };
    // Said once as the screen starts to wait (and again only for another
    // reason); `live` once a capture lands.
    const waitFor = (code: PaneStatusCode) => {
      if (newLoop.stopped || newLoop.waiting === code) return;
      newLoop.waiting = code;
      tell(waitingStatus(newLoop));
    };
    const tick = async () => {
      if (newLoop.stopped || newLoop.capturing || held.has(tmuxName)) return;
      newLoop.capturing = true;
      newLoop.tickStartedAt = Date.now();
      if (newLoop.followed) refreshLater(newLoop);
      const slow = setTimeout(() => waitFor('pane_capture_slow'), PANE_CAPTURE_SLOW_MS);
      try {
        // Read every beat: a screen the multiplexer can tell is unchanged isn't captured again (`polled`, Q-T1063).
        const [content, size] = await within(Promise.all([multiplexer.readScreen(tmuxName, { ...opts, polled: true }), multiplexer.screenSize(tmuxName)]), PANE_CAPTURE_TIMEOUT_MS);
        clearTimeout(slow);
        if (newLoop.stopped) return;
        const sizeKey = size ? `${size.cols}x${size.rows} ${size.alternate ? 1 : 0}` : null;
        newLoop.lastCapturedAt = Date.now();
        if (newLoop.waiting) {
          newLoop.waiting = null;
          tell({ status: 'live' });
        }
        if (content !== newLoop.lastContent || sizeKey !== newLoop.lastSize) {
          newLoop.lastContent = content;
          newLoop.lastSize = sizeKey;
          const update: PaneUpdate = {
            content,
            cols: size?.cols ?? 0,
            rows: size?.rows ?? 0,
            alternate: size?.alternate ?? false,
            capturedAt: new Date().toISOString(),
          };
          tell(update);
        }
      } catch (error) {
        clearTimeout(slow);
        if (newLoop.stopped) return;
        // Given up on: the host is that busy; the next beat tries again.
        if (error instanceof CaptureTimeout) {
          waitFor('pane_capture_slow');
          return;
        }
        // Gone only when tmux says the session is (killed mid-stream, its
        // shell exited): a busy host fails captures too (no processes left,
        // tmux timing out), and the pane is still there to watch.
        const presence = await within(Promise.resolve().then(() => multiplexer.sessionPresence(tmuxName)), PANE_CAPTURE_TIMEOUT_MS).catch(() => 'unknown' as const);
        if (newLoop.stopped) return;
        if (presence !== 'gone') {
          console.warn(`[pane] capturing ${tmuxName} failed, trying again:`, error instanceof Error ? error.message : error);
          waitFor('pane_capture_failed');
          return;
        }
        // Tell everyone once and stop polling; nothing left to watch.
        tell({ error: 'pane is no longer available' });
        halt(newLoop);
        loops.delete(key);
      } finally {
        newLoop.capturing = false;
        if (newLoop.again) {
          newLoop.again = false;
          captureSoon(newLoop);
        }
      }
    };
    newLoop.tick = tick;
    newLoop.interval = setInterval(() => void tick(), PANE_STREAM_INTERVAL_MS);
    loop = newLoop;
    loops.set(key, loop);
    void tick(); // paint immediately rather than waiting for the first interval tick
    // Polled until the multiplexer says it tells of the screen's changes.
    newLoop.unwatch = multiplexer.watchScreen(tmuxName, (event) => followScreen(newLoop, event));
  }

  loop.listeners.add(onUpdate);
  // Someone watches the pane: the poller follows closely again (its idle backoff ends).
  wakePoller();

  // A subscriber joining a loop that's already running (not the one that
  // just created it above) would otherwise see nothing until the pane
  // content next actually changes — for an idle pane, that can be a long
  // wait or never. Paint it with whatever the loop last captured, same as
  // a freshly-created loop's own immediate tick() does.
  if (loop.lastContent !== null) {
    const [cols, rows, alternate] = loop.lastSize ? loop.lastSize.split(/[x ]/) : [];
    onUpdate({
      content: loop.lastContent,
      cols: Number(cols ?? 0),
      rows: Number(rows ?? 0),
      alternate: alternate === '1',
      capturedAt: new Date().toISOString(),
    });
  }
  // And that it waits, when it does: the screen above may be behind.
  if (loop.waiting) onUpdate(waitingStatus(loop));

  return () => {
    const current = loops.get(key);
    if (!current) return;
    current.listeners.delete(onUpdate);
    if (current.listeners.size === 0) {
      halt(current);
      loops.delete(key);
    }
  };
}

/** What the multiplexer said of a watched screen (ADR 0111). */
function followScreen(loop: Loop, event: ScreenEvent): void {
  if (loop.stopped) return;
  if (event === 'watching' && !loop.followed) {
    loop.followed = true;
    clearInterval(loop.interval);
    loop.interval = undefined;
    refreshLater(loop);
    captureSoon(loop);
  } else if (event === 'changed' && loop.followed) {
    captureSoon(loop);
  } else if (event === 'polling' && loop.followed) {
    loop.followed = false;
    clearTimeout(loop.refresh);
    clearTimeout(loop.soon);
    loop.refresh = loop.soon = undefined;
    loop.interval = setInterval(() => void loop.tick(), PANE_STREAM_INTERVAL_MS);
    void loop.tick();
  }
}

/** A capture PANE_REUSE_MAX_MS after the last one, told of a change or not: makes up for one missed. */
function refreshLater(loop: Loop): void {
  clearTimeout(loop.refresh);
  loop.refresh = setTimeout(() => void loop.tick(), PANE_REUSE_MAX_MS);
}

/** A capture once the screen changed: now when the last one started a beat ago or more, else a beat after it. */
function captureSoon(loop: Loop): void {
  if (loop.stopped || !loop.followed || loop.soon) return;
  if (loop.capturing) {
    loop.again = true;
    return;
  }
  const wait = loop.tickStartedAt + PANE_STREAM_INTERVAL_MS - Date.now();
  if (wait <= 0) {
    void loop.tick();
    return;
  }
  loop.soon = setTimeout(() => {
    loop.soon = undefined;
    void loop.tick();
  }, wait);
}

function halt(loop: Loop): void {
  loop.stopped = true;
  clearInterval(loop.interval);
  clearTimeout(loop.refresh);
  clearTimeout(loop.soon);
  loop.unwatch?.();
  loop.unwatch = null;
}

function waitingStatus(loop: Loop): PaneStreamStatus {
  return { status: 'waiting', code: loop.waiting ?? 'pane_capture_slow', ageMs: loop.lastCapturedAt ? Date.now() - loop.lastCapturedAt : null };
}

/**
 * What a running terminal view's loop captured with attributes (`-e`)
 * within the last `maxAgeMs`, so a reader that needs the bottom of the
 * screen with attributes (sync/cliSuggestion.ts) can reuse it instead of
 * capturing again. Null when no such loop is running or its capture is
 * older. Its content may reach back into history; the screen is its end.
 */
export function recentAnsiCapture(tmuxName: string, maxAgeMs: number, now: number = Date.now()): string | null {
  for (const loop of loops.values()) {
    if (loop.tmuxName !== tmuxName || !loop.ansi || loop.stopped || loop.lastContent === null) continue;
    if (now - loop.lastCapturedAt <= maxAgeMs) return loop.lastContent;
  }
  return null;
}

/**
 * Stops every stream capturing this pane until the returned release is
 * called: what it shows meanwhile isn't for watching (sync/paneScroll.ts
 * pages a CLI's history). The release captures at once and sends the
 * screen again even when it is the same as before the hold, so watchers
 * also get what changed beside it (the history).
 */
export function holdPane(tmuxName: string): () => void {
  held.set(tmuxName, (held.get(tmuxName) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (held.get(tmuxName) ?? 1) - 1;
    if (left > 0) {
      held.set(tmuxName, left);
      return;
    }
    held.delete(tmuxName);
    for (const loop of loops.values()) {
      if (loop.tmuxName !== tmuxName || loop.stopped) continue;
      loop.lastContent = null;
      void loop.tick();
    }
  };
}

/**
 * Captures this pane again shortly, off the loop's own beat: input just went
 * in (terminal/snapshot.ts), and what it printed should not wait a whole
 * interval. Nothing when nobody watches it.
 */
export function nudge(tmuxName: string, delayMs = NUDGE_DELAY_MS): void {
  for (const loop of loops.values()) {
    if (loop.tmuxName !== tmuxName || loop.stopped) continue;
    setTimeout(() => void loop.tick(), delayMs).unref?.();
  }
}

// Long enough for a shell to echo what was typed and a quick command to print.
const NUDGE_DELAY_MS = 150;

/** Whether any stream is watching this pane. */
export function watching(tmuxName: string): boolean {
  for (const loop of loops.values()) if (loop.tmuxName === tmuxName && !loop.stopped) return true;
  return false;
}

export function __resetForTests(): void {
  for (const loop of loops.values()) halt(loop);
  loops.clear();
  held.clear();
}
