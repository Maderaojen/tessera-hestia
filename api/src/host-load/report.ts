import { channel } from 'node:diagnostics_channel';

// What the core reports of its own work, for whoever listens: the upkeep
// extension (ADR 0048) measures the host's load from it. A diagnostics
// channel, so the core names no listener and costs nothing while none is
// there; spawned processes need no report of the core's, Node publishes
// each on its own `child_process` channel.

/**
 * One pass of the poller over every session (polling/index.ts tick): how long it
 * took, and what it found (Q-T1268): sessions with something going, shown
 * in a chat on a screen, open in a terminal view.
 */
export const POLL_TICK_CHANNEL = 'hestia:poll-tick';
export type PollTickActivity = { busy: number; viewed: number; terminalViews: number };
export type PollTickMeasure = { ms: number; sessions: number } & Partial<PollTickActivity>;

const pollTick = channel(POLL_TICK_CHANNEL);

export function reportPollTick(measure: PollTickMeasure): void {
  if (pollTick.hasSubscribers) pollTick.publish(measure);
}

// How much slower than POLL_INTERVAL_MS the poller goes: 1 normally; the
// upkeep extension raises it while the backend is over its budget and
// brings it back once it isn't. The core only reads it.
export const MAX_POLL_PACE = 3;
let pace = 1;

export function setPollPace(factor: number): void {
  pace = Number.isFinite(factor) ? Math.min(MAX_POLL_PACE, Math.max(1, factor)) : 1;
}

export function pollPace(): number {
  return pace;
}
