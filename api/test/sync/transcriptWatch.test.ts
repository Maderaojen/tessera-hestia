import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRANSCRIPT_WATCH_DEBOUNCE_MS } from '../../src/config.js';
import { stopTranscriptWatches, syncTranscriptWatches, watchedTranscripts } from '../../src/sync/transcriptWatch.js';

// The real fs.watch by default; a test hands it a watcher of its own to
// say when a change comes (fs.watch says nothing about being ready).
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

/** A watcher that, like the real one, says nothing once closed. */
class FakeWatcher extends EventEmitter {
  closed = false;
  close(): void { this.closed = true; }
  change(eventType: 'change' | 'rename' = 'change'): void {
    if (!this.closed) this.emit('change', eventType, 'a.jsonl');
  }
}
function fakeWatch(): FakeWatcher {
  const fake = new FakeWatcher();
  vi.mocked(watch).mockImplementationOnce(() => fake as unknown as FSWatcher);
  return fake;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-watch-'));
});
afterEach(async () => {
  stopTranscriptWatches();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe('syncTranscriptWatches', () => {
  it('sees a watched transcript appended to', async () => {
    const file = path.join(dir, 'a.jsonl');
    await writeFile(file, '');
    const onChange = vi.fn();
    syncTranscriptWatches(new Map([['s1', file]]), onChange);
    // Appended to until the watch sees it: it may take a moment to start.
    await vi.waitFor(async () => {
      await appendFile(file, '{}\n');
      expect(onChange).toHaveBeenCalledWith('s1');
    }, { timeout: 2_000, interval: 50 });
  });

  it('says once per burst of changes that a watched transcript changed, after the debounce', () => {
    vi.useFakeTimers();
    const watcher = fakeWatch();
    const onChange = vi.fn();
    syncTranscriptWatches(new Map([['s1', path.join(dir, 'a.jsonl')]]), onChange);
    for (let i = 0; i < 5; i++) watcher.change();
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TRANSCRIPT_WATCH_DEBOUNCE_MS);
    expect(onChange.mock.calls).toEqual([['s1']]);
    watcher.change();
    vi.advanceTimersByTime(TRANSCRIPT_WATCH_DEBOUNCE_MS);
    expect(onChange.mock.calls).toEqual([['s1'], ['s1']]);
  });

  it('a file renamed away is said at once and no longer watched', () => {
    vi.useFakeTimers();
    const watcher = fakeWatch();
    const onChange = vi.fn();
    syncTranscriptWatches(new Map([['s1', path.join(dir, 'a.jsonl')]]), onChange);
    watcher.change('rename');
    expect(onChange.mock.calls).toEqual([['s1']]);
    expect(watcher.closed).toBe(true);
    expect(watchedTranscripts().size).toBe(0);
  });

  it('stops watching a session no longer wanted, and skips a file that is not there', () => {
    vi.useFakeTimers();
    const file = path.join(dir, 'a.jsonl');
    const watcher = fakeWatch();
    const onChange = vi.fn();
    syncTranscriptWatches(new Map([['s1', file], ['s2', path.join(dir, 'missing.jsonl')]]), onChange);
    expect(watchedTranscripts()).toEqual(new Map([['s1', file]]));
    // A change already waiting out its debounce isn't said either.
    watcher.change();
    syncTranscriptWatches(new Map(), onChange);
    expect(watchedTranscripts().size).toBe(0);
    expect(watcher.closed).toBe(true);
    watcher.change();
    vi.advanceTimersByTime(TRANSCRIPT_WATCH_DEBOUNCE_MS);
    expect(onChange).not.toHaveBeenCalled();
  });
});
