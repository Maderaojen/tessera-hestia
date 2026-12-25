import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeAdapter, claudeQueuedPrompts } from '../../src/providers/claude.js';
import { __resetTranscriptCacheForTests } from '../../src/providers/jsonl.js';

// Messages sent while Claude Code 2.1.312 was still replying (real main
// transcripts from an isolated run, structure only; the prompts are the
// run's own test prompts). The CLI holds each in its queue
// (`queue-operation` enqueue) and then either takes it into the turn going
// on (`remove`, reason absorbed_mid_turn, plus a queued_command attachment)
// or, once the reply is over, starts the next turn with it (`dequeue`, then
// a user record with promptSource "queued"). Two held at once are dequeued
// together into two user records answered by one reply.
const FIXTURES = path.join(import.meta.dirname, '../fixtures/queued-sends');

async function records(name: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(path.join(FIXTURES, name), 'utf-8');
  return text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

// The transcript as it stood right after the first record matching `at`.
function upTo(all: Record<string, unknown>[], at: (rec: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  const index = all.findIndex(at);
  if (index < 0) throw new Error('no such record in the fixture');
  return all.slice(0, index + 1);
}

const op = (operation: string) => (rec: Record<string, unknown>) => rec.type === 'queue-operation' && rec.operation === operation;
const userText = (text: string) => (rec: Record<string, unknown>) => rec.type === 'user' && (rec.message as { content?: unknown })?.content === text;
const queuedCommand = (rec: Record<string, unknown>) => rec.type === 'attachment' && (rec.attachment as { type?: string })?.type === 'queued_command';
const turnDuration = (rec: Record<string, unknown>) => rec.type === 'system' && rec.subtype === 'turn_duration';

describe('claudeQueuedPrompts: messages the CLI holds but has not written as messages yet', () => {
  it('holds a message from its enqueue until its user record, through the dequeue', async () => {
    const all = await records('claude.queued-after-reply.2.1.312.jsonl');
    const held = [{ text: 'Reply with just the word THIRD', at: '2026-10-28T08:50:50.783Z' }];
    expect(claudeQueuedPrompts(upTo(all, op('enqueue')))).toEqual(held);
    // Dequeued, the reply before it already over: still on its way in.
    expect(claudeQueuedPrompts(upTo(all, op('dequeue')))).toEqual(held);
    expect(claudeQueuedPrompts(upTo(all, turnDuration))).toEqual(held);
    expect(claudeQueuedPrompts(upTo(all, userText('Reply with just the word THIRD')))).toEqual([]);
    expect(claudeQueuedPrompts(all)).toEqual([]);
  });

  it('holds a message taken in mid-turn until its queued_command attachment', async () => {
    const all = await records('claude.absorbed-mid-turn.2.1.312.jsonl');
    const held = [{ text: 'Reply with just the word SECOND', at: '2026-10-28T08:49:45.261Z' }];
    expect(claudeQueuedPrompts(upTo(all, op('enqueue')))).toEqual(held);
    expect(claudeQueuedPrompts(upTo(all, op('remove')))).toEqual(held);
    expect(claudeQueuedPrompts(upTo(all, queuedCommand))).toEqual([]);
  });

  it('holds two at once, in the order sent, until each one is written', async () => {
    const all = await records('claude.two-queued-after-reply.2.1.312.jsonl');
    const alpha = { text: 'Reply with just the word ALPHA', at: '2026-10-28T08:55:24.327Z' };
    const beta = { text: 'Reply with just the word BETA', at: '2026-10-28T08:55:25.416Z' };
    expect(claudeQueuedPrompts(upTo(all, turnDuration))).toEqual([alpha, beta]);
    expect(claudeQueuedPrompts(upTo(all, userText(alpha.text)))).toEqual([beta]);
    expect(claudeQueuedPrompts(upTo(all, userText(beta.text)))).toEqual([]);
  });

  it('drops a message the CLI let go of without taking it (cleared on cancel)', () => {
    const recs = [
      { type: 'queue-operation', operation: 'enqueue', timestamp: 'T1', content: 'later please' },
      { type: 'queue-operation', operation: 'remove', timestamp: 'T2', content: 'later please', reason: 'cleared_on_cancel' },
    ];
    expect(claudeQueuedPrompts(recs)).toEqual([]);
  });
});

describe('claudeAdapter.parseTurns with messages queued behind a reply', () => {
  let dir: string;
  beforeEach(async () => {
    __resetTranscriptCacheForTests();
    dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-claude-queued-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps both of two messages dequeued together: the second joins the first as a follow-up', async () => {
    const file = path.join(dir, 'two.jsonl');
    await writeFile(file, await readFile(path.join(FIXTURES, 'claude.two-queued-after-reply.2.1.312.jsonl')));
    const turns = await claudeAdapter.parseTurns(file);
    expect(turns.map((turn) => turn.user.text)).toEqual([
      'Write a 400 word story about a fox. No tools.',
      'Reply with just the word ALPHA',
    ]);
    expect(turns[1]?.followUps).toEqual([{ text: 'Reply with just the word BETA', at: '2026-10-28T08:55:40.439Z' }]);
    expect(turns[1]?.assistant.text).toBe('(text)');
  });

  it('reads a message taken in mid-turn as a follow-up of that turn', async () => {
    const file = path.join(dir, 'absorbed.jsonl');
    await writeFile(file, await readFile(path.join(FIXTURES, 'claude.absorbed-mid-turn.2.1.312.jsonl')));
    const turns = await claudeAdapter.parseTurns(file);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.followUps).toEqual([{ text: 'Reply with just the word SECOND', at: '2026-10-28T08:49:45.259Z' }]);
  });
});
