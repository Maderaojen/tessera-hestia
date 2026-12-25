import { describe, expect, it } from 'vitest';
import { claudeMessagesFromRecords, claudeQueuedPrompts } from '../../src/providers/claude.js';
import { reconcileSends } from '../../src/sync/delivery.js';

// Two ways a `!` command's record comes later than the send, built from the
// shapes of a real Claude Code 2.1.332 transcript (2026-12-02, providers/
// claude-bash.ts): the record is written once the command has run, so a
// long command has none while it runs; and one typed while a reply is
// being written is queued (enqueued as what followed the `!`) and only run,
// and recorded, after the reply.

const user = (content: string, timestamp: string) => ({ type: 'user', timestamp, message: { role: 'user', content } });
const assistant = (text: string, timestamp: string) => ({ type: 'assistant', timestamp, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const turnEnd = (timestamp: string) => ({ type: 'system', subtype: 'turn_duration', timestamp });
const queue = (operation: string, timestamp: string, content?: string) => ({ type: 'queue-operation', operation, timestamp, ...(content ? { content } : {}) });
const messages = (records: unknown[]) => claudeMessagesFromRecords(records, false);

const BEFORE = [user('先看一下狀態', '2026-12-02T21:06:50.000Z'), assistant('好了。', '2026-12-02T21:07:13.980Z'), turnEnd('2026-12-02T21:07:14.500Z')];

describe('a long ! command typed at the idle prompt', () => {
  // Typed at :36.455, ran for 40 s; its record is written when it ends,
  // with the time it was typed, and its output right after.
  const SENT = '2026-12-02T21:07:36.455Z';
  const DONE = [...BEFORE, user('<bash-input>sleep 40 && make</bash-input>', SENT), user('<bash-stdout>built</bash-stdout><bash-stderr></bash-stderr>', '2026-12-02T21:08:16.600Z')];
  const send = { text: '!sleep 40 && make', at: SENT, flagged: false };

  it('is confirmed once it has run, read as typed with its output', () => {
    expect(messages(DONE).at(-1)).toEqual(expect.objectContaining({ text: '!sleep 40 && make', ts: SENT, shellOutput: { stdout: 'built', stderr: '' } }));
    expect(reconcileSends([send], messages(DONE), Date.parse('2026-12-02T21:08:17.000Z'))).toEqual([]);
    // Flagged in the meantime, the flag is taken back the same way.
    expect(reconcileSends([{ ...send, flagged: true }], messages(DONE), Date.parse('2026-12-02T21:08:17.000Z'))).toEqual([]);
  });

  // Not handled (docs/plans/chat-notices.md 步驟 3): while it runs the
  // transcript has nothing of it, so past the 25 s echo timeout it is shown
  // as possibly undelivered until it ends. What would tell it is running
  // (the pane while a `!` command runs) isn't verified yet.
  it.fails('is not flagged as possibly undelivered while it is still running', () => {
    expect(reconcileSends([send], messages(BEFORE), Date.parse('2026-12-02T21:08:05.000Z'))).toBeNull();
  });
});

describe('a ! command typed while a reply is being written', () => {
  // `!ls` sent at :41.016 during a reply: queued as `ls`; the reply ends at
  // :54.671, the queue hands it over (dequeue), and its record is written
  // once it has run, with the time it started.
  const SENT = '2026-12-02T21:07:41.016Z';
  const REPLYING = [user('再查一次', '2026-12-02T21:07:30.000Z'), queue('enqueue', SENT, 'ls')];
  const DONE = [
    ...REPLYING, assistant('查好了。', '2026-12-02T21:07:54.671Z'), turnEnd('2026-12-02T21:07:55.718Z'), queue('dequeue', '2026-12-02T21:07:55.766Z'),
    user('<bash-input>ls</bash-input>', '2026-12-02T21:07:55.780Z'), user('<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>', '2026-12-02T21:07:56.958Z'),
  ];
  const send = { text: '!ls', at: SENT, flagged: false, midReply: true };

  it('is held in the queue as what followed the !, and not once it has run', () => {
    expect(claudeQueuedPrompts(REPLYING)).toEqual([{ text: 'ls', at: SENT }]);
    expect(claudeQueuedPrompts(DONE.slice(0, -2))).toEqual([{ text: 'ls', at: SENT }]);
    expect(claudeQueuedPrompts(DONE)).toEqual([]);
  });

  it('waits out the reply, then is confirmed by its record, read as typed with its output', () => {
    expect(reconcileSends([send], messages(REPLYING), Date.parse('2026-12-02T21:08:00.000Z'), Date.parse('2026-12-02T21:07:54.000Z'))).toBeNull();
    expect(messages(DONE).at(-1)).toEqual(expect.objectContaining({ text: '!ls', shellOutput: { stdout: 'a.txt', stderr: '' } }));
    expect(reconcileSends([send], messages(DONE), Date.parse('2026-12-02T21:07:57.500Z'), Date.parse('2026-12-02T21:07:54.671Z'))).toEqual([]);
  });
});
