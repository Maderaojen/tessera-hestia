import { POLL_IDLE_MAX_MS, POLL_IDLE_STEP_TICKS, POLL_INTERVAL_MS } from '../config.js';

// The poller's idle backoff (Q-T1063):
// how long it waits before the next pass, from how many passes in a row
// found nothing going (polling/pass-activity.ts), and the wake that ends that
// at once. Anyone that knows something just started — input typed into a
// session (multiplexer/tmux/run.ts), a screen opening a session
// (push/index.ts presence, streams/pane-stream.ts) — calls wakePoller(); it names no
// listener, the poller subscribes (onPollerWake). Load's own slowdown is
// apart (host-load/report.ts pollPace); polling/index.ts takes the longer.

let quietPasses = 0;
const wakeListeners = new Set<() => void>();

/** One pass is over: whether it found nothing going. */
export function notePass(quiet: boolean): void {
  quietPasses = quiet ? quietPasses + 1 : 0;
}

/**
 * The wait before the next pass, idle backoff only: POLL_INTERVAL_MS,
 * doubled after every POLL_IDLE_STEP_TICKS quiet passes in a row, at most
 * POLL_IDLE_MAX_MS.
 */
export function idleDelayMs(): number {
  const steps = Math.floor(quietPasses / POLL_IDLE_STEP_TICKS);
  return Math.min(POLL_IDLE_MAX_MS, POLL_INTERVAL_MS * 2 ** Math.min(steps, 16));
}

/** Something just started: the poller goes back to its own pace now. */
export function wakePoller(): void {
  const wasSlow = quietPasses >= POLL_IDLE_STEP_TICKS;
  quietPasses = 0;
  if (!wasSlow) return;
  for (const listener of wakeListeners) listener();
}

/** Called on every wake that ends a backoff; returns the unsubscribe. */
export function onPollerWake(listener: () => void): () => void {
  wakeListeners.add(listener);
  return () => wakeListeners.delete(listener);
}

export function __resetPollCadenceForTests(): void {
  quietPasses = 0;
  wakeListeners.clear();
}
