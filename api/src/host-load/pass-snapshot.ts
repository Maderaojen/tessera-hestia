import { AsyncLocalStorage } from 'node:async_hooks';

// One poll pass reads the host once (ADR 0048, docs/specs/host-upkeep.md
// step 3). A pass looked at each session in turn, and each look started its
// own processes — tmux display-message, two ps — so 14 sessions cost about
// 40 processes a pass. Inside a pass (withPassSnapshot), a reading the
// whole host can answer (every pane on a tmux server, the process table) is
// taken once, the first time it is needed, and every session's look is
// answered from it. Anything that changes tmux during the pass drops what
// was taken (invalidatePassSnapshot), so a look after a keypress reads
// again. Outside a pass — a route answering a person — nothing is shared:
// each look reads live, as before.

// A pass's readings, and whether the pass is over. Each reading keeps the
// generation of tmux changes it was taken in.
type Snapshot = { readings: Map<string, Promise<unknown>>; over: boolean };
const scope = new AsyncLocalStorage<Snapshot>();

// Bumped by every change to tmux, from whatever async context made it
// (invalidatePassSnapshot): a route's new-session runs outside the pass,
// and clearing only the snapshot of the context that wrote left the pass
// listing the panes as they were before it (2026-12-13: a session opened
// then was found missing and marked dead).
let generation = 0;
const takenIn = new WeakMap<Promise<unknown>, number>();

export async function withPassSnapshot<T>(run: () => Promise<T>): Promise<T> {
  const snapshot: Snapshot = { readings: new Map(), over: false };
  try {
    return await scope.run(snapshot, run);
  } finally {
    // A timer or listener started in the pass keeps its store after it
    // ends; from then on it reads live, as outside any pass.
    snapshot.over = true;
    snapshot.readings.clear();
  }
}

// When each reading was taken, for those reused only while fresh (maxAgeMs).
const takenAt = new WeakMap<Promise<unknown>, number>();

/**
 * Inside a pass: the reading under `key`, taken once; outside one (or
 * after its pass ended): null (read live). With `maxAgeMs`, a reading
 * older than that is taken again: for a look whose answer moves on its
 * own (a pane's text), so a step that waits and looks again within the
 * pass still sees the pane as it is now. A reading taken before tmux last
 * changed is taken again.
 */
export function oncePerPass<T>(key: string, read: () => Promise<T>, maxAgeMs?: number): Promise<T> | null {
  const snapshot = scope.getStore();
  if (!snapshot || snapshot.over) return null;
  const { readings } = snapshot;
  let reading = readings.get(key) as Promise<T> | undefined;
  if (reading && takenIn.get(reading) !== generation) reading = undefined;
  if (reading && maxAgeMs !== undefined && performance.now() - (takenAt.get(reading) ?? 0) > maxAgeMs) reading = undefined;
  if (!reading) {
    reading = read();
    takenAt.set(reading, performance.now());
    takenIn.set(reading, generation);
    readings.set(key, reading);
    // A failed reading isn't kept: the next look tries again (or reads live).
    reading.catch(() => { if (readings.get(key) === reading) readings.delete(key); });
  }
  return reading;
}

/** Something changed tmux, from any context: what every pass took of it is out of date. */
export function invalidatePassSnapshot(): void {
  generation += 1;
  scope.getStore()?.readings.clear();
}

export type SharedReadingOptions = {
  /**
   * A reading that fails is answered with the last one that worked, if it
   * is at most this old (ms); without it, or past it, the failure is the
   * answer. For readings whose last answer is still the best one to act on
   * (the process table on a busy host), not for ones that must be current.
   */
  keepLastMs?: number;
};

/**
 * Outside a pass too, one reading of the host shared by everyone asking for
 * it while it is taken and for `maxAgeMs` after (Q-T1063): the process
 * table, read on their own beats by the poll pass, the host status and the
 * terminal views, was one ps each. `forget` drops what was taken
 * (something changed what it read).
 *
 * On a busy host (2026-12-12, quasar at load 49–72 under test jobs) a ps
 * took longer than maxAgeMs, so every reader after that moment started
 * another ps beside the one still running; they piled up and were killed
 * at their timeout. So: a reading still being taken is always shared,
 * whatever its age; a reading is fresh for as long as it took to take (at
 * least maxAgeMs), so a slow host is read less often; and with keepLastMs
 * a failed reading is answered with the last good one, and counts as
 * taken (the next try waits as long as the failure took).
 */
export function sharedReading<T>(read: () => Promise<T>, maxAgeMs: number, options: SharedReadingOptions = {}): { get(): Promise<T>; forget(): void } {
  let reading: Promise<T> | null = null;
  let pending = false;
  let settledAt = 0;
  let freshFor = maxAgeMs;
  let lastGood: { value: T; at: number } | null = null;
  return {
    get() {
      if (reading && (pending || performance.now() - settledAt <= freshFor)) return reading;
      const started = performance.now();
      const settle = () => {
        if (reading !== next) return;
        pending = false;
        settledAt = performance.now();
        freshFor = Math.max(maxAgeMs, settledAt - started);
      };
      const next: Promise<T> = read().then(
        (value) => {
          lastGood = { value, at: performance.now() };
          settle();
          return value;
        },
        (error: unknown) => {
          const kept = lastGood;
          if (options.keepLastMs !== undefined && kept && performance.now() - kept.at <= options.keepLastMs) {
            settle();
            return kept.value;
          }
          if (reading === next) { reading = null; pending = false; }
          throw error;
        },
      );
      reading = next;
      pending = true;
      return next;
    },
    forget() {
      reading = null;
      pending = false;
    },
  };
}
