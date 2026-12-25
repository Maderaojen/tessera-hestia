import { describe, expect, it } from 'vitest';
import { createScheduler, type ScheduleTimers } from '../src/schedule/index.js';

// The host's one schedule (ADR 0113): a pass runs every so often and when
// woken, never overlapping itself, its failures logged, all of it stopped
// at shutdown. Driven by a clock of the test's own, so nothing waits.

/** A clock the test moves by hand: `advance` runs whatever falls due, `flush` what was asked for soon. */
function manualClock() {
  type Timer = { at: number; every: number; run: () => void; live: boolean };
  let now = 0;
  const timers: Timer[] = [];
  const soon: (() => void)[] = [];
  const clock: ScheduleTimers = {
    every(run, ms) { const timer = { at: now + ms, every: ms, run, live: true }; timers.push(timer); return timer; },
    after(run, ms) { const timer = { at: now + ms, every: 0, run, live: true }; timers.push(timer); return timer; },
    cancel(timer) { (timer as Timer).live = false; },
    soon(run) { soon.push(run); },
  };
  const flush = async () => {
    while (soon.length) soon.shift()!();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.live && timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      if (due.every) due.at += due.every; else due.live = false;
      due.run();
      await flush();
    }
    now = end;
  };
  return { clock, advance, flush, live: () => timers.filter((timer) => timer.live).length };
}

/** A pass that counts its runs and can be held open. */
function counted() {
  const seen = { runs: 0, inside: 0, most: 0 };
  let hold: Promise<void> | null = null;
  let release = () => {};
  return {
    seen,
    holdNext() { hold = new Promise<void>((resolve) => { release = resolve; }); },
    release: () => { release(); hold = null; },
    async run() {
      seen.runs += 1;
      seen.inside += 1;
      seen.most = Math.max(seen.most, seen.inside);
      if (hold) await hold;
      seen.inside -= 1;
    },
  };
}

describe('schedule', () => {
  it('runs a pass every everyMs, the first after one interval unless said', async () => {
    const { clock, advance } = manualClock();
    const schedule = createScheduler({ timers: clock });
    const pass = counted();
    schedule.every({ id: 'a', everyMs: 1000, run: pass.run });
    await advance(999);
    expect(pass.seen.runs).toBe(0);
    await advance(2001);
    expect(pass.seen.runs).toBe(3);
  });

  it('runs at once when firstAfterMs is 0, and after firstAfterMs when it is given', async () => {
    const { clock, advance, flush } = manualClock();
    const schedule = createScheduler({ timers: clock });
    const now = counted();
    const later = counted();
    schedule.every({ id: 'now', everyMs: 60_000, firstAfterMs: 0, run: now.run });
    schedule.every({ id: 'later', everyMs: 3_600_000, firstAfterMs: 60_000, run: later.run });
    await flush();
    expect(now.seen.runs).toBe(1);
    expect(later.seen.runs).toBe(0);
    await advance(60_000);
    expect(later.seen.runs).toBe(1);
    expect(now.seen.runs).toBe(2);
  });

  it('drops a tick while a run is under way: never two at once', async () => {
    const { clock, advance, flush } = manualClock();
    const schedule = createScheduler({ timers: clock });
    const pass = counted();
    schedule.every({ id: 'slow', everyMs: 1000, run: pass.run });
    pass.holdNext();
    await advance(1000);
    await advance(3000);
    expect(pass.seen.runs).toBe(1);
    pass.release();
    await flush();
    await advance(1000);
    expect(pass.seen.runs).toBe(2);
    expect(pass.seen.most).toBe(1);
  });

  it('runs once more after a run under way when woken during it, however often', async () => {
    const { clock, flush } = manualClock();
    const schedule = createScheduler({ timers: clock });
    const pass = counted();
    const handle = schedule.every({ id: 'woken', everyMs: 0, run: pass.run });
    pass.holdNext();
    const first = handle.run();
    handle.wake();
    handle.wake();
    await flush();
    pass.release();
    await first;
    expect(pass.seen.runs).toBe(2);
    expect(pass.seen.most).toBe(1);
  });

  it('logs a failed run with its id and keeps the schedule', async () => {
    const { clock, advance } = manualClock();
    const logged: string[] = [];
    const schedule = createScheduler({ timers: clock, log: (line) => logged.push(line) });
    let runs = 0;
    schedule.every({ id: 'broken', everyMs: 1000, run: () => { runs += 1; throw new Error('no'); } });
    await advance(2000);
    expect(runs).toBe(2);
    expect(logged).toEqual(['[schedule] broken: a run failed', '[schedule] broken: a run failed']);
  });

  it('stops one pass, or every pass at shutdown, and starts none after', async () => {
    const { clock, advance, flush, live } = manualClock();
    const schedule = createScheduler({ timers: clock });
    const one = counted();
    const other = counted();
    const handle = schedule.every({ id: 'one', everyMs: 1000, run: one.run });
    schedule.every({ id: 'other', everyMs: 1000, run: other.run });
    handle.stop();
    await advance(1000);
    expect(one.seen.runs).toBe(0);
    expect(other.seen.runs).toBe(1);
    schedule.stop();
    expect(live()).toBe(0);
    const late = counted();
    schedule.every({ id: 'late', everyMs: 1000, firstAfterMs: 0, run: late.run }).wake();
    await flush();
    await advance(5000);
    expect(other.seen.runs).toBe(1);
    expect(late.seen.runs).toBe(0);
  });

  it('replaces a pass registered again under the same id', async () => {
    const { clock, advance } = manualClock();
    const schedule = createScheduler({ timers: clock });
    const first = counted();
    const second = counted();
    schedule.every({ id: 'same', everyMs: 1000, run: first.run });
    schedule.every({ id: 'same', everyMs: 1000, run: second.run });
    await advance(1000);
    expect(first.seen.runs).toBe(0);
    expect(second.seen.runs).toBe(1);
  });
});
