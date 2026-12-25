import { afterEach, describe, expect, it } from 'vitest';
import type { ReplyDraftEvent } from '../src/contract/replyDraft.js';
import {
  __resetReplyDraftsForTests, clearReplyDraft, currentReplyDraft, endReplyDraft, mergeReading, noteReplyDraft, noteTranscriptWritten, observeReplyDraft, readReplyDraft,
} from '../src/sync/replyDraft.js';

const reading = (text: string, partial = false) => ({ text, partial });

function events(): ReplyDraftEvent[] {
  const seen: ReplyDraftEvent[] = [];
  observeReplyDraft((event) => seen.push(event));
  return seen;
}

afterEach(() => __resetReplyDraftsForTests());

describe('the reply being written (sync/replyDraft.ts)', () => {
  it('publishes a reading only when it changed, keeps it while nothing is readable, and drops it when cleared', () => {
    const seen = events();
    noteReplyDraft('s', reading('Hel'));
    noteReplyDraft('s', reading('Hel'));
    noteReplyDraft('s', reading('Hello'));
    // A tool runs, the model thinks, the view is scrolled back: what was shown stays.
    noteReplyDraft('s', null);
    expect(currentReplyDraft('s')?.text).toBe('Hello');
    clearReplyDraft('s');
    clearReplyDraft('s');
    expect(seen.map((event) => event.draft?.text ?? null)).toEqual(['Hel', 'Hello', null]);
    expect(currentReplyDraft('s')).toBeNull();
  });

  it('keeps a long block\'s first rows once they are pushed off the screen', () => {
    noteReplyDraft('s', reading('one\ntwo\nthree\nfou'));
    noteReplyDraft('s', reading('two\nthree\nfour\nfive', true));
    noteReplyDraft('s', reading('four\nfive\nsix', true));
    expect(currentReplyDraft('s')).toMatchObject({ text: 'one\ntwo\nthree\nfour\nfive\nsix', partial: false });
  });

  it('stops at once when the transcript grows, and a block finished after the last look is not shown again', () => {
    const seen = events();
    noteReplyDraft('s', reading('First block, half'));
    noteTranscriptWritten('s');
    expect(currentReplyDraft('s')).toBeNull();
    // The block, finished, still on screen: written.
    noteReplyDraft('s', reading('First block, half and done'));
    noteReplyDraft('s', reading('First block, half and done'));
    expect(currentReplyDraft('s')).toBeNull();
    // The next block being written: a draft again.
    noteReplyDraft('s', reading('Second'));
    expect(currentReplyDraft('s')?.text).toBe('Second');
    expect(seen.map((event) => event.draft?.text ?? null)).toEqual(['First block, half', null, 'Second']);
  });

  it('forgets what was written once the turn is over', () => {
    noteTranscriptWritten('s');
    noteReplyDraft('s', reading('Same text'));
    endReplyDraft('s');
    noteReplyDraft('s', reading('Same text'));
    expect(currentReplyDraft('s')?.text).toBe('Same text');
  });

  it('reads nothing from a runtime that cannot, an unreadable pane, or a screen scrolled back', () => {
    const runtime = { replyDraft: () => reading('x') };
    expect(readReplyDraft(undefined, 'screen', false)).toBeNull();
    expect(readReplyDraft(runtime, null, false)).toBeNull();
    expect(readReplyDraft(runtime, 'screen', true)).toBeNull();
    expect(readReplyDraft(runtime, 'screen', false)).toEqual(reading('x'));
  });
});

describe('mergeReading', () => {
  it('takes the same block grown, and keeps what it holds of a shorter reading', () => {
    expect(mergeReading(reading('Hel'), reading('Hello'))).toEqual(reading('Hello'));
    expect(mergeReading(reading('Hello'), reading('Hel'))).toEqual(reading('Hello'));
  });

  it('joins a reading whose top was off the screen where its rows line up, the last kept row grown', () => {
    expect(mergeReading(reading('a\nb\nc\nd'), reading('c\nd and more\ne', true))).toEqual(reading('a\nb\nc\nd and more\ne'));
    // Seen only partly from the start: still partial.
    expect(mergeReading(reading('b\nc\nd', true), reading('c\nd\ne', true))).toEqual(reading('b\nc\nd\ne', true));
  });

  it('takes a reading with nothing in common, or one row in common only, as another block', () => {
    expect(mergeReading(reading('a\nb'), reading('x\ny', true))).toEqual(reading('x\ny', true));
    expect(mergeReading(reading('a\n'), reading('\nz\nq', true))).toEqual(reading('\nz\nq', true));
    expect(mergeReading(reading('First block'), reading('Second'))).toEqual(reading('Second'));
  });
});
