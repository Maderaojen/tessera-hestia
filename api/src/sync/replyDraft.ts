import type { ReplyDraft, ReplyDraftEvent } from '../contract/replyDraft.js';
import type { RuntimeDriver } from '../runtimes/types.js';

// The reply each session's CLI is writing, as last read off its screen by
// the reply poll (polling/index.ts), for the chat to show before the transcript
// has it (contract replyDraft.ts). In memory only: a backend restart loses
// nothing that matters, the next poll reads it again. Apart from
// streams/session-stream.ts, whose events all carry a session and are stored;
// only a stream that asked (`include=draft`, routes/events.ts) gets these.

// What is shown only grows: the screen is a window that moves, so each
// reading is joined to what was kept (mergeReading) — a long block's first
// rows pushed off the screen's top stay — and a reading of nothing (a tool
// runs, the model thinks, a question, the view scrolled back) keeps what was
// shown. It goes once the transcript has it (noteTranscriptWritten), the
// turn ends (endReplyDraft) or a prompt asks (clearReplyDraft).
const drafts = new Map<string, ReplyDraft>();
// Once the transcript grows, what the screen shows has been written:
// Claude writes a block once it is done, and the block stays on screen
// after. The first reading after that (null until there is one: the poll
// may have last read the block before it was finished) is taken as
// written, and so is every reading the same as it; one that differs, the
// next block being written, is a draft again.
const landed = new Map<string, string | null>();
const observers = new Set<(event: ReplyDraftEvent) => void>();

export function observeReplyDraft(observer: (event: ReplyDraftEvent) => void): () => void {
  observers.add(observer);
  return () => observers.delete(observer);
}

export function currentReplyDraft(sessionId: string): ReplyDraft | null {
  return drafts.get(sessionId) ?? null;
}

type Reading = { text: string; partial: boolean };

/**
 * One screen reading joined to the text kept so far. The same block grown
 * (it starts with what was kept): the reading. A reading whose top was off
 * the screen: what was kept up to where the reading's first rows line up
 * with its end (the last kept row may have grown since), then the reading.
 * Nothing in common (another block): the reading alone.
 */
export function mergeReading(kept: Reading | null, reading: Reading): Reading {
  if (!kept) return reading;
  if (reading.text.startsWith(kept.text)) return { text: reading.text, partial: kept.partial && reading.partial };
  if (kept.text.startsWith(reading.text)) return kept;
  if (!reading.partial) return reading;
  const keptRows = kept.text.split('\n');
  const rows = reading.text.split('\n');
  for (let at = Math.max(0, keptRows.length - rows.length); at < keptRows.length; at++) {
    const overlap = keptRows.length - at;
    let lines = true;
    for (let i = 0; i < overlap && lines; i++) {
      const last = i === overlap - 1;
      lines = last ? rows[i]!.startsWith(keptRows[at + i]!) : rows[i] === keptRows[at + i];
    }
    // One row in common could be any blank or rule: two at least, unless that is all the reading has.
    if (lines && (overlap >= 2 || rows.length === 1)) return { text: [...keptRows.slice(0, at), ...rows].join('\n'), partial: kept.partial };
  }
  return reading;
}

/** What the screen shows now (null: nothing readable, what is shown stays); published only when it changed. */
export function noteReplyDraft(sessionId: string, reading: Reading | null): void {
  const before = drafts.get(sessionId);
  if (reading && landed.has(sessionId)) {
    const written = landed.get(sessionId);
    if (written === null) landed.set(sessionId, reading.text);
    if (written === null || written === reading.text) reading = null;
    else landed.delete(sessionId);
  }
  if (!reading) return;
  const next = mergeReading(before ?? null, reading);
  if (before && before.text === next.text && before.partial === next.partial) return;
  const draft: ReplyDraft = { text: next.text, partial: next.partial, updatedAt: new Date().toISOString() };
  drafts.set(sessionId, draft);
  publish({ type: 'draft', sessionId, draft });
}

/** Something else takes the reply's place (a permission prompt): nothing is being written. */
export function clearReplyDraft(sessionId: string): void {
  if (!drafts.delete(sessionId)) return;
  publish({ type: 'draft', sessionId, draft: null });
}

/** The transcript grew: what is shown has been written, and stops being a draft at once. */
export function noteTranscriptWritten(sessionId: string): void {
  landed.set(sessionId, null);
  if (!drafts.delete(sessionId)) return;
  publish({ type: 'draft', sessionId, draft: null });
}

/** The turn is over (or never was): nothing is being written, nothing to remember. */
export function endReplyDraft(sessionId: string): void {
  landed.delete(sessionId);
  clearReplyDraft(sessionId);
}

/** The reply poll's reading of one capture: none from a runtime that can't read it, or a screen scrolled back. */
export function readReplyDraft(runtime: Pick<RuntimeDriver, 'replyDraft'> | null | undefined, screen: string | null, scrolledBack: boolean): { text: string; partial: boolean } | null {
  if (!runtime?.replyDraft || screen === null || scrolledBack) return null;
  return runtime.replyDraft(screen);
}

function publish(event: ReplyDraftEvent): void {
  for (const observer of observers) observer(event);
}

export function __resetReplyDraftsForTests(): void {
  drafts.clear();
  landed.clear();
  observers.clear();
}
