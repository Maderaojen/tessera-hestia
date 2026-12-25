import { watch, type FSWatcher } from 'node:fs';
import { TRANSCRIPT_WATCH_DEBOUNCE_MS } from '../config.js';

// The transcripts of the replies being written, watched for changes so what
// is already written shows without waiting for the next poll
// (TRANSCRIPT_WATCH_DEBOUNCE_MS). Only a hint to read sooner: the poller
// still reads every transcript on its own interval, so a watch that can't be
// opened, errors out, or misses a change (a file replaced rather than
// appended to, an editor-style rename) costs latency, never content. One
// watch per session, opened and closed as the poller says which sessions
// are replying (polling/index.ts).

type Watch = { file: string; watcher: FSWatcher; timer: NodeJS.Timeout | null };

const watches = new Map<string, Watch>();

function close(sessionId: string): void {
  const entry = watches.get(sessionId);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.watcher.close();
  watches.delete(sessionId);
}

/**
 * Watches exactly these sessions' transcripts (session id → file): new ones
 * are opened, ones no longer wanted (or now another file) closed.
 * `onChange` runs once per burst of changes, after the debounce.
 */
export function syncTranscriptWatches(wanted: ReadonlyMap<string, string>, onChange: (sessionId: string) => void): void {
  for (const [sessionId, entry] of watches) {
    if (wanted.get(sessionId) !== entry.file) close(sessionId);
  }
  for (const [sessionId, file] of wanted) {
    if (watches.has(sessionId)) continue;
    let watcher: FSWatcher;
    try {
      // Never keeps the process alive on its own.
      watcher = watch(file, { persistent: false });
    } catch {
      continue; // gone or unreadable right now: the poll covers it, the next sync retries
    }
    const entry: Watch = { file, watcher, timer: null };
    watches.set(sessionId, entry);
    watcher.on('change', (eventType) => {
      // A rename means this file is no longer the one being written to (or
      // was replaced): drop the watch; the next sync opens it again if
      // it is still wanted.
      if (eventType === 'rename') {
        close(sessionId);
        onChange(sessionId);
        return;
      }
      if (entry.timer) return;
      entry.timer = setTimeout(() => {
        entry.timer = null;
        onChange(sessionId);
      }, TRANSCRIPT_WATCH_DEBOUNCE_MS);
    });
    watcher.on('error', () => close(sessionId));
  }
}

/** Closes every watch (the poller stopping). */
export function stopTranscriptWatches(): void {
  for (const sessionId of [...watches.keys()]) close(sessionId);
}

/** Tests only: which sessions are watched, and which file. */
export function watchedTranscripts(): Map<string, string> {
  return new Map([...watches].map(([sessionId, entry]) => [sessionId, entry.file]));
}
