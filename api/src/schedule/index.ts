// The host's one schedule (ADR 0113): every pass the backend runs on its
// own — now and then, and when something says it may be needed — goes
// through here, the core's and the modules' alike (modules through
// ModuleHost.schedule). What each pass does is its owner's; how it is run
// is only here:
//
// - every `everyMs`, the first one `firstAfterMs` after it is registered
//   (0: at once, soon after; left out: after the first `everyMs`);
// - never overlapping itself: a tick while it runs is dropped (the run
//   under way is that tick's), a `wake` while it runs asks for one more
//   right after (something changed that the run may already have read
//   past), and any number of wakes during one run ask for only one more;
// - a run that throws or rejects is logged with the pass's id and the
//   schedule goes on;
// - its timers never keep the process alive (unref), and `stop` (the
//   shutdown, shutdown/index.ts) cancels every one and starts no more.
//
// The clock is a parameter (`timers`), so a test drives it without waiting.
// Passes are level-triggered by their owners' design (they read what is and
// act on it), so a tick dropped or a run more changes nothing.

/** A pass run on the schedule. */
export type ScheduledPass = {
  /** Its name in the log (`<owner>.<what>`). Registering an id again replaces the earlier pass. */
  id: string;
  /** How often it runs besides its wakes; 0: only when woken. */
  everyMs: number;
  /** When its first run comes: 0 at once (soon after), left out after the first `everyMs`. */
  firstAfterMs?: number;
  /** What it resolves to is not read. */
  run(): Promise<unknown> | void;
};

export type ScheduleHandle = {
  /** Something changed: a run soon, never in the caller's way (one more after the current, if one runs). */
  wake(): void;
  /** A run now, as `wake`, resolving once it (and the one it may have asked for) is done. */
  run(): Promise<void>;
  /** No more runs of this pass; one under way finishes. */
  stop(): void;
};

export type Scheduler = {
  every(pass: ScheduledPass): ScheduleHandle;
  /** Every pass stopped and no new one started (the shutdown). */
  stop(): void;
};

/** The clock a schedule runs on; the real one unless a test gives its own. */
export type ScheduleTimers = {
  every(run: () => void, ms: number): unknown;
  after(run: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
  /** After the caller's turn: a wake never runs inside the caller. */
  soon(run: () => void): void;
};

const realTimers: ScheduleTimers = {
  every(run, ms) {
    const timer = setInterval(run, ms);
    timer.unref();
    return timer;
  },
  after(run, ms) {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  cancel(timer) {
    clearInterval(timer as ReturnType<typeof setInterval>);
  },
  soon(run) {
    setImmediate(run);
  },
};

const inert: ScheduleHandle = { wake() {}, run: async () => {}, stop() {} };

export function createScheduler(options: { timers?: ScheduleTimers; log?: (line: string, error: unknown) => void } = {}): Scheduler {
  const timers = options.timers ?? realTimers;
  const log = options.log ?? ((line: string, error: unknown) => console.error(line, error));
  type Entry = { pass: ScheduledPass; running: Promise<void> | null; again: boolean; timers: unknown[]; stopped: boolean };
  const entries = new Map<string, Entry>();
  let stopped = false;

  function start(entry: Entry): Promise<void> {
    entry.running = (async () => {
      do {
        entry.again = false;
        try {
          await entry.pass.run();
        } catch (error) {
          log(`[schedule] ${entry.pass.id}: a run failed`, error);
        }
      } while (entry.again && !entry.stopped);
    })().finally(() => { entry.running = null; });
    return entry.running;
  }

  /** A tick: dropped while a run is under way. */
  function tick(entry: Entry): void {
    if (!entry.stopped && !entry.running) void start(entry);
  }

  /** A wake: one more after the run under way, or one now. */
  function rerun(entry: Entry): Promise<void> {
    if (entry.stopped) return entry.running ?? Promise.resolve();
    if (entry.running) {
      entry.again = true;
      return entry.running;
    }
    return start(entry);
  }

  function halt(entry: Entry): void {
    entry.stopped = true;
    for (const timer of entry.timers) timers.cancel(timer);
    entry.timers = [];
    if (entries.get(entry.pass.id) === entry) entries.delete(entry.pass.id);
  }

  return {
    every(pass) {
      if (stopped) return inert;
      const earlier = entries.get(pass.id);
      if (earlier) halt(earlier);
      const entry: Entry = { pass, running: null, again: false, timers: [], stopped: false };
      entries.set(pass.id, entry);
      if (pass.everyMs > 0) entry.timers.push(timers.every(() => tick(entry), pass.everyMs));
      if (pass.firstAfterMs === 0) timers.soon(() => tick(entry));
      else if (pass.firstAfterMs !== undefined) entry.timers.push(timers.after(() => tick(entry), pass.firstAfterMs));
      return {
        wake: () => { timers.soon(() => { void rerun(entry); }); },
        run: () => rerun(entry),
        stop: () => halt(entry),
      };
    },
    stop() {
      stopped = true;
      for (const entry of [...entries.values()]) halt(entry);
    },
  };
}

/** The host's one schedule (ModuleHost.schedule, module-host/ports.ts; stopped by the shutdown, main.ts). */
export const hostScheduler = createScheduler();
