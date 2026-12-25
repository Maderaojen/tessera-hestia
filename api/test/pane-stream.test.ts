import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readScreen = vi.fn();
const screenSize = vi.fn();
const sessionPresence = vi.fn();
const watchScreen = vi.fn();
vi.mock('../src/multiplexer/index.js', () => ({
  readScreen: (...args: unknown[]) => readScreen(...args),
  screenSize: (...args: unknown[]) => screenSize(...args),
  sessionPresence: (...args: unknown[]) => sessionPresence(...args),
  watchScreen: (...args: unknown[]) => watchScreen(...args),
}));

let paneStream: typeof import('../src/streams/pane-stream.js');
const { PANE_CAPTURE_SLOW_MS, PANE_CAPTURE_TIMEOUT_MS, PANE_REUSE_MAX_MS } = await import('../src/config.js');

beforeEach(async () => {
  vi.useFakeTimers();
  readScreen.mockReset();
  screenSize.mockReset();
  screenSize.mockResolvedValue({ cols: 133, rows: 40 });
  sessionPresence.mockReset();
  sessionPresence.mockResolvedValue('present');
  watchScreen.mockReset();
  watchScreen.mockReturnValue(null);
  paneStream = await import('../src/streams/pane-stream.js');
  paneStream.__resetForTests();
});

afterEach(() => {
  paneStream.__resetForTests();
  vi.useRealTimers();
});

async function flush(): Promise<void> {
  // Let the fire-and-forget `void tick()` promise chain settle.
  await vi.advanceTimersByTimeAsync(0);
}

describe('pane-stream subscribe', () => {
  it('delivers an immediate snapshot to a new subscriber, including current pane size', async () => {
    readScreen.mockResolvedValue('screen v1');
    screenSize.mockResolvedValue({ cols: 133, rows: 40 });
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    expect(updates).toEqual([{ content: 'screen v1', cols: 133, rows: 40, alternate: false, capturedAt: expect.any(String) }]);
  });

  // Q-T1063: the poller's idle backoff ends when someone opens a terminal view.
  it('ends the poller\'s idle backoff when someone starts watching a pane', async () => {
    const cadence = await import('../src/host-load/poll-cadence.js');
    const { POLL_IDLE_MAX_MS, POLL_INTERVAL_MS } = await import('../src/config.js');
    readScreen.mockResolvedValue('screen v1');
    try {
      for (let pass = 0; pass < 12; pass += 1) cadence.notePass(true);
      expect(cadence.idleDelayMs()).toBe(POLL_IDLE_MAX_MS);
      paneStream.subscribe('hestia-x', { ansi: true }, () => {});
      expect(cadence.idleDelayMs()).toBe(POLL_INTERVAL_MS);
    } finally {
      cadence.__resetPollCadenceForTests();
    }
  });

  // Q-T1063: read every beat, so an unchanged screen needn't be captured again.
  it('reads the screen as one read over and over', async () => {
    readScreen.mockResolvedValue('screen v1');
    paneStream.subscribe('hestia-x', { ansi: true, history: 300 }, () => {});
    await flush();
    expect(readScreen).toHaveBeenCalledWith('hestia-x', { ansi: true, history: 300, polled: true });
  });

  it('notifies again when only the pane size changes, even if content text is identical', async () => {
    readScreen.mockResolvedValue('same text');
    screenSize.mockResolvedValue({ cols: 80, rows: 24 });
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    expect(updates).toHaveLength(1);

    // A real terminal attached and tmux resized the pane (window-size
    // latest) — the text capture happens to be unchanged, but the frontend
    // still needs to know to re-render xterm.js at the new dimensions.
    screenSize.mockResolvedValue({ cols: 133, rows: 40 });
    await vi.advanceTimersByTimeAsync(700);
    expect(updates).toHaveLength(2);
    expect(updates[1]).toEqual({ content: 'same text', cols: 133, rows: 40, alternate: false, capturedAt: expect.any(String) });

    // The CLI went into (or out of) its full-screen view: the terminal view
    // scrolls it differently (sync/paneScroll.ts).
    screenSize.mockResolvedValue({ cols: 133, rows: 40, alternate: true });
    await vi.advanceTimersByTimeAsync(700);
    expect(updates).toHaveLength(3);
    expect(updates[2]).toMatchObject({ alternate: true });
  });

  it('only notifies again when content actually changes', async () => {
    readScreen.mockResolvedValue('same');
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    await vi.advanceTimersByTimeAsync(700);
    await vi.advanceTimersByTimeAsync(700);
    expect(updates).toHaveLength(1); // still "same" every tick — no duplicate events

    readScreen.mockResolvedValue('changed');
    await vi.advanceTimersByTimeAsync(700);
    expect(updates).toHaveLength(2);
  });

  it('shares one underlying poll loop across multiple subscribers to the same view', async () => {
    readScreen.mockResolvedValue('shared');
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await flush();
    const callsAfterSubscribe = readScreen.mock.calls.length;
    await vi.advanceTimersByTimeAsync(700);
    // one more capture-pane call total for the tick, not one per subscriber
    expect(readScreen.mock.calls.length).toBe(callsAfterSubscribe + 1);
  });

  it('stops polling once the last subscriber unsubscribes', async () => {
    readScreen.mockResolvedValue('x');
    const unsubscribe = paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await flush();
    unsubscribe();
    readScreen.mockClear();
    await vi.advanceTimersByTimeAsync(700);
    await vi.advanceTimersByTimeAsync(700);
    expect(readScreen).not.toHaveBeenCalled();
  });

  it('different history/ansi options for the same tmux session get separate loops', async () => {
    readScreen.mockResolvedValue('x');
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    paneStream.subscribe('hestia-x', { ansi: true, history: 100 }, () => {});
    await flush();
    // two distinct capture-pane calls (different opts), not deduped together
    expect(readScreen.mock.calls.length).toBe(2);
  });

  it('notifies listeners with an error and stops polling if the pane disappears', async () => {
    readScreen.mockRejectedValue(new Error('no such pane'));
    sessionPresence.mockResolvedValue('gone');
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    expect(updates).toEqual([{ error: 'pane is no longer available' }]);

    readScreen.mockClear();
    await vi.advanceTimersByTimeAsync(700);
    expect(readScreen).not.toHaveBeenCalled(); // loop already stopped itself
  });
});

// The host too busy to capture the pane in time (load in the hundreds,
// tmux slow to start): the stream says so instead of going quiet, and says
// when it caught up (contract/terminal.ts PaneStreamStatus).
describe('pane-stream on a busy host', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  it('says the screen is waiting once a capture runs past the threshold, and live once it lands', async () => {
    readScreen.mockResolvedValue('screen v1');
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    expect(updates).toHaveLength(1);

    const slow = deferred<string>();
    readScreen.mockReturnValue(slow.promise);
    await vi.advanceTimersByTimeAsync(700 + PANE_CAPTURE_SLOW_MS);
    expect(updates[1]).toEqual({ status: 'waiting', code: 'pane_capture_slow', ageMs: expect.any(Number) });
    expect((updates[1] as { ageMs: number }).ageMs).toBeGreaterThanOrEqual(PANE_CAPTURE_SLOW_MS);
    expect(updates).toHaveLength(2); // said once, not on every beat

    slow.resolve('screen v2');
    readScreen.mockResolvedValue('screen v2');
    await flush();
    expect(updates.slice(2)).toEqual([{ status: 'live' }, expect.objectContaining({ content: 'screen v2' })]);
  });

  it('says live again even when the screen it caught up to is the same', async () => {
    readScreen.mockResolvedValue('same');
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    const slow = deferred<string>();
    readScreen.mockReturnValue(slow.promise);
    await vi.advanceTimersByTimeAsync(700 + PANE_CAPTURE_SLOW_MS);
    slow.resolve('same');
    await flush();
    expect(updates.slice(1)).toEqual([expect.objectContaining({ status: 'waiting' }), { status: 'live' }]);
  });

  it('starts no capture while the last one is still running', async () => {
    const slow = deferred<string>();
    readScreen.mockReturnValue(slow.promise);
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await vi.advanceTimersByTimeAsync(700 * 5);
    expect(readScreen).toHaveBeenCalledTimes(1);
    slow.resolve('done');
    await vi.advanceTimersByTimeAsync(700);
    expect(readScreen).toHaveBeenCalledTimes(2);
  });

  it('gives up on a capture that never comes back and tries again', async () => {
    readScreen.mockReturnValue(new Promise(() => {}));
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await vi.advanceTimersByTimeAsync(PANE_CAPTURE_TIMEOUT_MS + 700);
    expect(readScreen.mock.calls.length).toBeGreaterThan(1);
    expect(updates[0]).toEqual({ status: 'waiting', code: 'pane_capture_slow', ageMs: null });
  });

  it('a capture that fails while the pane is still there says waiting and keeps watching', async () => {
    readScreen.mockResolvedValue('screen v1');
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();

    readScreen.mockRejectedValue(new Error('fork: Resource temporarily unavailable'));
    sessionPresence.mockResolvedValue('unknown');
    await vi.advanceTimersByTimeAsync(700);
    expect(updates[1]).toEqual({ status: 'waiting', code: 'pane_capture_failed', ageMs: expect.any(Number) });
    expect(updates.some((u) => typeof u === 'object' && u !== null && 'error' in u)).toBe(false);

    readScreen.mockResolvedValue('screen v2');
    await vi.advanceTimersByTimeAsync(700);
    expect(updates.slice(2)).toEqual([{ status: 'live' }, expect.objectContaining({ content: 'screen v2' })]);
  });

  it('a viewer joining while the screen waits hears that it waits', async () => {
    readScreen.mockResolvedValue('screen v1');
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await flush();
    readScreen.mockReturnValue(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(700 + PANE_CAPTURE_SLOW_MS);

    const late: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => late.push(u));
    expect(late).toEqual([expect.objectContaining({ content: 'screen v1' }), { status: 'waiting', code: 'pane_capture_slow', ageMs: expect.any(Number) }]);
  });
});

describe('recentAnsiCapture', () => {
  it("hands out a running attribute loop's capture while it is fresh, never a plain one", async () => {
    readScreen.mockResolvedValue('\x1b[2mghost\x1b[0m');
    const stopPlain = paneStream.subscribe('hestia-y', {}, () => undefined);
    await flush();
    expect(paneStream.recentAnsiCapture('hestia-y', 1_500)).toBeNull();
    stopPlain();

    const stop = paneStream.subscribe('hestia-y', { ansi: true, history: 300 }, () => undefined);
    await flush();
    expect(paneStream.recentAnsiCapture('hestia-y', 1_500)).toBe('\x1b[2mghost\x1b[0m');
    expect(paneStream.recentAnsiCapture('hestia-y', 1_500, Date.now() + 5_000)).toBeNull();
    expect(paneStream.recentAnsiCapture('hestia-other', 1_500)).toBeNull();
    stop();
    expect(paneStream.recentAnsiCapture('hestia-y', 1_500)).toBeNull();
  });
});

describe('holdPane', () => {
  it('captures nothing while held, and sends the screen again on release even when it is the same', async () => {
    readScreen.mockResolvedValue('bottom');
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (u) => updates.push(u));
    await flush();
    expect(updates).toHaveLength(1);

    const release = paneStream.holdPane('hestia-x');
    readScreen.mockClear().mockResolvedValue('a page further back');
    await vi.advanceTimersByTimeAsync(2_100);
    expect(readScreen).not.toHaveBeenCalled();

    readScreen.mockResolvedValue('bottom');
    release();
    await flush();
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({ content: 'bottom' });
    release();
    await flush();
    expect(updates).toHaveLength(2);
  });

  it('holds until the last of several holds is released', async () => {
    readScreen.mockResolvedValue('bottom');
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await flush();
    const first = paneStream.holdPane('hestia-x');
    const second = paneStream.holdPane('hestia-x');
    readScreen.mockClear();
    first();
    await vi.advanceTimersByTimeAsync(1_400);
    expect(readScreen).not.toHaveBeenCalled();
    second();
    await flush();
    expect(readScreen).toHaveBeenCalled();
  });
});

// ADR 0111: where the multiplexer tells when a watched screen changed
// (tmux's control mode), the view captures on its word, not every beat.
describe('pane-stream on a screen the multiplexer follows', () => {
  type Say = (event: 'watching' | 'changed' | 'polling') => void;
  let say: Say;
  let unwatch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    unwatch = vi.fn();
    watchScreen.mockImplementation((_name: string, onEvent: Say) => {
      say = onEvent;
      return unwatch;
    });
    readScreen.mockResolvedValue('screen v1');
  });

  async function followed(): Promise<unknown[]> {
    const updates: unknown[] = [];
    paneStream.subscribe('hestia-x', { ansi: true }, (update) => updates.push(update));
    await flush();
    say('watching');
    // Told so, it captures once more, a beat after the last capture (it may have missed a change meanwhile).
    await vi.advanceTimersByTimeAsync(700);
    return updates;
  }

  it('polls until it is told the screen is followed, then captures only when it changed', async () => {
    paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await vi.advanceTimersByTimeAsync(1_400);
    expect(readScreen).toHaveBeenCalledTimes(3); // at once, and two beats
    say('watching');
    await vi.advanceTimersByTimeAsync(700);
    readScreen.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(readScreen).not.toHaveBeenCalled();
    say('changed');
    await flush();
    expect(readScreen).toHaveBeenCalledTimes(1);
  });

  it('captures at once after a quiet spell, then at most once a beat however often it changes', async () => {
    const updates = await followed();
    await vi.advanceTimersByTimeAsync(3_000);
    readScreen.mockClear();
    for (let at = 0; at < 2_100; at += 100) {
      readScreen.mockResolvedValue(`screen at ${at}`);
      say('changed');
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(700);
    // 2.1 s of changes every 100 ms: at 0, 700, 1400, 2100 ms.
    expect(readScreen).toHaveBeenCalledTimes(4);
    expect(updates.at(-1)).toMatchObject({ content: 'screen at 2000' });
  });

  it('captures a change told while a capture runs once that one lands', async () => {
    await followed();
    await vi.advanceTimersByTimeAsync(3_000);
    readScreen.mockClear();
    let land!: (text: string) => void;
    readScreen.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
    say('changed');
    await flush();
    say('changed');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readScreen).toHaveBeenCalledTimes(1);
    land('slow screen');
    await vi.advanceTimersByTimeAsync(700);
    expect(readScreen).toHaveBeenCalledTimes(2);
  });

  it('captures an unchanged screen every PANE_REUSE_MAX_MS all the same', async () => {
    await followed();
    readScreen.mockClear();
    await vi.advanceTimersByTimeAsync(PANE_REUSE_MAX_MS * 3);
    expect(readScreen).toHaveBeenCalledTimes(3);
  });

  it('polls every beat again once told it can no longer follow', async () => {
    await followed();
    readScreen.mockClear();
    say('polling');
    await vi.advanceTimersByTimeAsync(2_100);
    expect(readScreen).toHaveBeenCalledTimes(4); // at once, and three beats
  });

  it('stops following when the last watcher leaves, and when the pane is gone', async () => {
    const stop = paneStream.subscribe('hestia-x', { ansi: true }, () => {});
    await flush();
    stop();
    expect(unwatch).toHaveBeenCalledTimes(1);
    paneStream.subscribe('hestia-y', { ansi: true }, () => {});
    await flush();
    say('watching');
    readScreen.mockRejectedValue(new Error('gone'));
    sessionPresence.mockResolvedValue('gone');
    say('changed');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(unwatch).toHaveBeenCalledTimes(2);
  });

  it('still captures nothing while the pane is held', async () => {
    await followed();
    await vi.advanceTimersByTimeAsync(1_000);
    readScreen.mockClear();
    const release = paneStream.holdPane('hestia-x');
    say('changed');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readScreen).not.toHaveBeenCalled();
    release();
    await flush();
    expect(readScreen).toHaveBeenCalledTimes(1);
  });
});
