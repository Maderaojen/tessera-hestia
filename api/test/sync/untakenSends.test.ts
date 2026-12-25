import { describe, expect, it } from 'vitest';
import type { ConversationSegment, OutgoingSend, QueuedSend } from '../../src/records/types.js';
import { untakenSends } from '../../src/sync/untakenSends.js';

const NOW = '2026-12-25T00:01:00Z';
const sent = (text: string, more: Partial<OutgoingSend> = {}): OutgoingSend => ({ text, at: '2026-12-25T00:00:50Z', flagged: false, ...more });
const conversation = (unconfirmedSends: OutgoingSend[], state: ConversationSegment['transcript']['state'] = 'resolved') => (
  { id: 'c1', unconfirmedSends, transcript: { state, file: null, identity: null } } as unknown as ConversationSegment
);
const held: QueuedSend = { text: '等著的', pastes: [{ start: 0, end: 1 }], at: '2026-12-25T00:00:55Z', stage: 'waiting_answer', since: NOW, reason: null };

describe('what a CLI leaves untaken as it ends', () => {
  it('keeps the message typed that its transcript never showed, off the conversation', () => {
    const seen = sent('舊的', { flagged: true });
    expect(untakenSends({}, conversation([seen, sent('接著做')]), 'why', NOW)).toEqual({
      queuedSend: { text: '接著做', pastes: [], at: '2026-12-25T00:00:50Z', stage: 'start_failed', since: NOW, reason: 'why', conversationId: 'c1' },
      unconfirmedSends: [seen],
    });
  });

  it('keeps the one still held as it was, and one typed before it first', () => {
    expect(untakenSends({ queuedSend: held }, conversation([]), 'why', NOW)?.queuedSend).toMatchObject({ text: '等著的', pastes: held.pastes, stage: 'start_failed', reason: 'why' });
    expect(untakenSends({ queuedSend: held }, conversation([sent('先送的')]), 'why', NOW)?.queuedSend.text).toBe('先送的\n\n等著的');
  });

  it('never one that may have arrived: received, given back, told already, or a transcript that can\'t be told apart', () => {
    for (const more of [{ receivedAt: NOW }, { cancelled: true as const }, { flagged: true }]) {
      expect(untakenSends({}, conversation([sent('接著做', more)]), 'why', NOW)).toBeNull();
    }
    expect(untakenSends({}, conversation([sent('接著做')], 'ambiguous'), 'why', NOW)).toBeNull();
    expect(untakenSends({}, conversation([]), 'why', NOW)).toBeNull();
  });
});
