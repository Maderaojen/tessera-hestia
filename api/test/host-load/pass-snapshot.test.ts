import { describe, expect, it, vi } from 'vitest';
import { invalidatePassSnapshot, oncePerPass, sharedReading, withPassSnapshot } from '../../src/host-load/pass-snapshot.js';

describe('a poll pass\'s snapshot of the host', () => {
  it('takes a reading once in a pass, and not at all outside one', async () => {
    let reads = 0;
    const read = async () => { reads += 1; return reads; };
    expect(oncePerPass('x', read)).toBeNull();
    await withPassSnapshot(async () => {
      expect(await oncePerPass('x', read)).toBe(1);
      expect(await oncePerPass('x', read)).toBe(1);
      expect(await oncePerPass('y', read)).toBe(2);
    });
    await withPassSnapshot(async () => {
      expect(await oncePerPass('x', read)).toBe(3);
    });
  });

  it('reads again after something changed tmux, or after a failed reading', async () => {
    let reads = 0;
    await withPassSnapshot(async () => {
      expect(await oncePerPass('x', async () => ++reads)).toBe(1);
      invalidatePassSnapshot();
      expect(await oncePerPass('x', async () => ++reads)).toBe(2);
      await expect(oncePerPass('z', async () => { throw new Error('gone'); })).rejects.toThrow('gone');
      expect(await oncePerPass('z', async () => 'back')).toBe('back');
    });
  });

  // 2026-12-13: a session opened by a route while a pass ran was missing
  // from the pass's list (the route's write cleared only its own context's
  // snapshot), and the pass's reconcile marked it dead.
  it('reads again after tmux changed from outside the pass too', async () => {
    let reads = 0;
    let changedOutside!: () => void;
    const outside = new Promise<void>((resolve) => { changedOutside = resolve; });
    // Started before the pass, as a route's handler is: its context has no snapshot.
    const route = outside.then(() => invalidatePassSnapshot());
    await withPassSnapshot(async () => {
      expect(await oncePerPass('x', async () => ++reads)).toBe(1);
      changedOutside();
      await route;
      expect(await oncePerPass('x', async () => ++reads)).toBe(2);
    });
  });

  // A timer or listener started inside a pass keeps the pass's store after
  // the pass is over: what it reads then must be read live, not the pass's
  // readings from minutes ago.
  it('is no snapshot any more once its pass is over, for what the pass left running', async () => {
    let reads = 0;
    let later!: Promise<number | null>;
    let resume!: () => void;
    const after = new Promise<void>((resolve) => { resume = resolve; });
    await withPassSnapshot(async () => {
      expect(await oncePerPass('x', async () => ++reads)).toBe(1);
      later = after.then(() => oncePerPass('x', async () => ++reads));
    });
    resume();
    expect(await later).toBeNull();
  });
});

describe('a reading shared outside a pass', () => {
  it('answers everyone asking while it is taken and for a moment after, then reads again', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      let reads = 0;
      const shared = sharedReading(async () => ++reads, 500);
      expect(await Promise.all([shared.get(), shared.get()])).toEqual([1, 1]);
      vi.advanceTimersByTime(400);
      expect(await shared.get()).toBe(1);
      vi.advanceTimersByTime(200);
      expect(await shared.get()).toBe(2);
      shared.forget();
      expect(await shared.get()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow reading is shared until it ends, and kept as long as it took (no ps beside a ps still running)', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      let reads = 0;
      let finish: (() => void) | null = null;
      const shared = sharedReading(() => new Promise<number>((resolve) => { const n = ++reads; finish = () => resolve(n); }), 500);
      const first = shared.get();
      vi.advanceTimersByTime(3_000);
      expect(shared.get()).toBe(first);
      expect(reads).toBe(1);
      finish!();
      expect(await first).toBe(1);
      vi.advanceTimersByTime(2_900);
      expect(await shared.get()).toBe(1);
      vi.advanceTimersByTime(200);
      void shared.get();
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('with keepLastMs, a failed reading is answered with the last good one while it is that young, and the next try waits as long as the failure took', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      let reads = 0;
      let fail = false;
      const shared = sharedReading(async () => {
        reads += 1;
        if (fail) { vi.advanceTimersByTime(2_000); throw new Error('ps timed out'); }
        return `table ${reads}`;
      }, 500, { keepLastMs: 30_000 });
      expect(await shared.get()).toBe('table 1');
      fail = true;
      vi.advanceTimersByTime(600);
      expect(await shared.get()).toBe('table 1');
      expect(reads).toBe(2);
      vi.advanceTimersByTime(1_900);
      expect(await shared.get()).toBe('table 1');
      expect(reads).toBe(2);
      vi.advanceTimersByTime(30_000);
      await expect(shared.get()).rejects.toThrow('ps timed out');
      fail = false;
      expect(await shared.get()).toBe('table 4');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps no failed reading', async () => {
    let fail = true;
    const shared = sharedReading(async () => { if (fail) throw new Error('busy'); return 'ok'; }, 60_000);
    await expect(shared.get()).rejects.toThrow('busy');
    fail = false;
    expect(await shared.get()).toBe('ok');
  });
});
