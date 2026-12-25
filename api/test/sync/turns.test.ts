import { describe, expect, it } from 'vitest';
import { awaitedSendStillComing, awaitedTurnLanded, diffTurns, revisedTurns, turnsInOrder, type TurnChanges } from '../../src/sync/turns.js';
import type { Binding } from '../../src/sync/binding.js';
import type { Turn } from '../../src/records/types.js';

function turn(index: number, userAt: string, followUpAts: string[] = []): Turn {
  return {
    index,
    user: { text: `q${index}`, at: userAt },
    ...(followUpAts.length > 0 ? { followUps: followUpAts.map((at) => ({ text: 'more', at })) } : {}),
    assistant: { text: `a${index}`, at: userAt },
  };
}

const NONE: TurnChanges = { newTurns: [], grownLast: null };

describe('awaitedTurnLanded', () => {
  const earlier = turn(1, '2026-10-05T02:00:00.000Z');

  it('counts a new turn as the awaited one arriving', () => {
    expect(awaitedTurnLanded({ turns: [earlier], lastUserMessageAt: '2026-10-05T02:10:00.000Z' }, { newTurns: [turn(2, '2026-10-05T02:10:01.000Z')], grownLast: null })).toBe(true);
  });

  it('counts the last stored turn when it holds the send — it was stored while still being written', () => {
    const stored = turn(2, '2026-10-05T02:09:59.500Z'); // recorded a moment before the send was
    expect(awaitedTurnLanded({ turns: [earlier, stored], lastUserMessageAt: '2026-10-05T02:10:00.000Z' }, NONE)).toBe(true);
  });

  it('does not count an earlier turn growing while a later send waits', () => {
    const grown = { ...earlier, assistant: { text: 'a1 and more', at: earlier.assistant.at } };
    expect(awaitedTurnLanded({ turns: [earlier], lastUserMessageAt: '2026-10-05T02:10:00.000Z' }, { newTurns: [], grownLast: grown })).toBe(false);
  });

  it('counts a send that joined the last turn as a follow-up', () => {
    const joined = turn(1, '2026-10-05T02:00:00.000Z', ['2026-10-05T02:10:02.000Z']);
    expect(awaitedTurnLanded({ turns: [earlier], lastUserMessageAt: '2026-10-05T02:10:00.000Z' }, { newTurns: [], grownLast: joined })).toBe(true);
  });

  it('does not hold a reply open on a transcript without usable times', () => {
    expect(awaitedTurnLanded({ turns: [{ ...earlier, user: { text: 'q', at: null } }], lastUserMessageAt: '2026-10-05T02:10:00.000Z' }, NONE)).toBe(true);
  });

  it('does not hold a reply open with no send time to compare against', () => {
    expect(awaitedTurnLanded({ turns: [earlier], lastUserMessageAt: null }, NONE)).toBe(true);
  });

  it('is false with nothing stored', () => {
    expect(awaitedTurnLanded({ turns: [], lastUserMessageAt: '2026-10-05T02:10:00.000Z' }, NONE)).toBe(false);
  });
});

describe('awaitedSendStillComing', () => {
  const sentAt = '2026-10-28T08:50:50.700Z';
  const text = 'Reply with just the word THIRD';
  function binding(adapter: { queued?: { text: string; at: string | null }[]; messages?: { role: 'user' | 'assistant'; text: string; ts: string | null }[] }) {
    return {
      file: '/t.jsonl',
      conversation: { lastUserMessageAt: sentAt, lastUserMessageText: text },
      adapter: {
        parseMessages: async () => adapter.messages ?? [],
        ...(adapter.queued ? { parseQueuedPrompts: async () => adapter.queued! } : {}),
      },
    } as unknown as Binding;
  }

  it('is coming while the CLI holds it in its queue', async () => {
    expect(await awaitedSendStillComing(binding({ queued: [{ text, at: '2026-10-28T08:50:50.783Z' }] }))).toBe(true);
  });

  it('is coming once its message is written with no reply yet', async () => {
    const messages = [{ role: 'user' as const, text, ts: '2026-10-28T08:51:05.557Z' }];
    expect(await awaitedSendStillComing(binding({ queued: [], messages }))).toBe(true);
  });

  it("is not coming on no evidence: a send the transcript shows nothing of is the delivery check's", async () => {
    const earlier = [{ role: 'user' as const, text: 'before', ts: '2026-10-28T08:50:48.638Z' }, { role: 'assistant' as const, text: 'story', ts: '2026-10-28T08:51:05.509Z' }];
    expect(await awaitedSendStillComing(binding({ queued: [], messages: earlier }))).toBe(false);
    // Nor for a CLI that records no queue.
    expect(await awaitedSendStillComing(binding({ messages: earlier }))).toBe(false);
  });

  it('does not take an older queued copy of the same text for it', async () => {
    expect(await awaitedSendStillComing(binding({ queued: [{ text, at: '2026-10-28T08:40:00.000Z' }] }))).toBe(false);
  });

  it('is coming while the CLI holds a ! command in its queue, queued without the ! (Claude Code 2.1.332)', async () => {
    const bang = (sent: string) => ({ ...binding({ queued: [{ text: 'ls', at: '2026-10-28T08:50:50.783Z' }] }), conversation: { lastUserMessageAt: sentAt, lastUserMessageText: sent } }) as Binding;
    expect(await awaitedSendStillComing(bang('!ls'))).toBe(true);
    expect(await awaitedSendStillComing(bang('! ls'))).toBe(true);
    expect(await awaitedSendStillComing(bang('!pwd'))).toBe(false);
  });
});


describe('revisedTurns — a `!` command\'s output', () => {
  it('adds the output a newer parse reads to a stored turn that lacks it, and nothing else changes', () => {
    const stored: Turn = { index: 3, user: { text: '! ls', at: '2026-12-03T10:00:00.000Z' }, assistant: { text: 'Two files.', at: '2026-12-03T10:00:02.000Z' } };
    const parsed: Turn = { ...stored, index: 1, user: { ...stored.user, shellOutput: { stdout: 'a\nb', stderr: '' } } };
    expect(revisedTurns([parsed], [stored])).toEqual([{ ...stored, user: { ...stored.user, shellOutput: { stdout: 'a\nb', stderr: '' } } }]);
    expect(revisedTurns([parsed], [{ ...stored, user: parsed.user }])).toEqual([]);
  });
});

// A CLI that drops its early turns from its own transcript (Agy 1.5.23
// compacting a long conversation marks them status 5): the transcript then
// counts its turns from fewer, and its positions are no longer this
// conversation's. What's stored keeps going on from its own last number.
describe('turn numbers keep going up when the transcript drops its early turns', () => {
  const stored = [turn(1, '2026-12-03T03:19:00.000Z'), turn(2, '2026-12-03T03:23:00.000Z'), turn(3, '2026-12-03T03:31:00.000Z')];

  it('a new turn the transcript numbers lower than the last stored one comes after it', () => {
    const parsed = [turn(1, '2026-12-03T03:31:00.000Z'), turn(2, '2026-12-03T04:04:00.000Z'), turn(3, '2026-12-03T04:08:00.000Z')];
    const { newTurns } = diffTurns(parsed, { turns: stored, transcriptTurnOffset: 0 });
    expect(newTurns.map((t) => [t.index, t.user.at])).toEqual([[4, '2026-12-03T04:04:00.000Z'], [5, '2026-12-03T04:08:00.000Z']]);
  });

  it('numbers that already go up are kept as they are', () => {
    const parsed = [...stored, turn(4, '2026-12-03T04:04:00.000Z')];
    expect(diffTurns(parsed, { turns: stored, transcriptTurnOffset: 0 }).newTurns.map((t) => t.index)).toEqual([4]);
  });
});

describe('turnsInOrder', () => {
  it('stored numbers that went back or repeat are numbered on from the last good one', () => {
    const at = (h: number) => `2026-12-03T${String(h).padStart(2, '0')}:00:00.000Z`;
    const mixed = [turn(1, at(1)), turn(2, at(2)), turn(3, at(3)), turn(2, at(4)), turn(2, at(5)), turn(1, at(6))];
    expect(turnsInOrder(mixed)?.map((t) => [t.index, t.user.at])).toEqual([[1, at(1)], [2, at(2)], [3, at(3)], [4, at(4)], [5, at(5)], [6, at(6)]]);
  });

  it('turns already in order: nothing to do', () => {
    expect(turnsInOrder([turn(1, '2026-12-03T01:00:00.000Z'), turn(3, '2026-12-03T02:00:00.000Z')])).toBeNull();
    expect(turnsInOrder([])).toBeNull();
  });
});
