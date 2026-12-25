import { describe, expect, it, vi } from 'vitest';
import { HANDOFF_MESSAGES } from '../../../src/contract/continuity.js';
import { backfillSegmentHandoffs, derivedHandoff } from '../../../src/extensions/continuity/segment-backfill.js';
import type { ModuleConversation, ModuleHandoffRecord } from '../../../src/module-host/types.js';

const BRIEF = '/work/repo/.hestia/handoffs/20261005-024513Z-dc6ee9c1.md';
const turn = (text: string) => ({ index: 0, user: { text, at: '' }, assistant: { text: 'ok', at: '' } });
const conversation = (patch: Partial<ModuleConversation>): ModuleConversation => ({
  sessionId: 's1', conversationId: 'c2', sequence: 2, startReason: 'provider_switch', turns: [], ...patch,
} as ModuleConversation);

describe('derivedHandoff', () => {
  it('from the briefing message: the short id, the file, the previous conversation', () => {
    const found = derivedHandoff(conversation({ turns: [turn(HANDOFF_MESSAGES.briefAsk(BRIEF)) as never] }), conversation({ conversationId: 'c1', sequence: 1 }));
    expect(found).toEqual({
      handoffId: 'dc6ee9c1', trigger: null, fromConversationId: 'c1', briefSource: null, source: null, briefNote: null, briefNoteCode: null, confirm: null,
      briefAmended: null, derived: true, briefFile: '.hestia/handoffs/20261005-024513Z-dc6ee9c1.md',
    });
  });

  it('also the incoming LLM\'s briefing, and one after something else', () => {
    const turns = [turn('hi'), turn(HANDOFF_MESSAGES.briefIncomingAuto(BRIEF))] as never;
    expect(derivedHandoff(conversation({ turns }), undefined)).toMatchObject({ handoffId: 'dc6ee9c1', fromConversationId: null });
  });

  it.each([
    ['not a provider switch', conversation({ startReason: 'clear', turns: [turn(HANDOFF_MESSAGES.briefAsk(BRIEF)) as never] })],
    ['already marked', conversation({ handoff: { handoffId: 'x' } as never, turns: [turn(HANDOFF_MESSAGES.briefAsk(BRIEF)) as never] })],
    ['no briefing', conversation({ turns: [turn('請幫我看這個 .hestia/handoffs/x-dc6ee9c1.md') as never] })],
    ['a briefing without a brief file', conversation({ turns: [turn(HANDOFF_MESSAGES.briefAsk('/work/notes.md')) as never] })],
    ['a briefing too far in', conversation({ turns: [turn('a'), turn('b'), turn('c'), turn(HANDOFF_MESSAGES.briefAsk(BRIEF))] as never })],
  ])('none when %s', (_name, segment) => {
    expect(derivedHandoff(segment, undefined)).toBeNull();
  });
});

describe('backfillSegmentHandoffs', () => {
  it('fills in what is missing, once', async () => {
    const conversations = [
      conversation({ conversationId: 'c2', sequence: 2, turns: [turn(HANDOFF_MESSAGES.briefAsk(BRIEF)) as never] }),
      // Another session's, in between: not the one before it.
      conversation({ sessionId: 's2', conversationId: 'c9', sequence: 1, startReason: 'launch' }),
      conversation({ conversationId: 'c1', sequence: 1, startReason: 'launch' }),
    ];
    const recordHandoff = vi.fn(async (_s: string, id: string, handoff: ModuleHandoffRecord) => {
      conversations.find((c) => c.conversationId === id)!.handoff = handoff;
      return true;
    });
    expect(await backfillSegmentHandoffs({ list: async () => conversations, recordHandoff })).toBe(1);
    expect(recordHandoff).toHaveBeenCalledWith('s1', 'c2', expect.objectContaining({ handoffId: 'dc6ee9c1', fromConversationId: 'c1' }));
    expect(await backfillSegmentHandoffs({ list: async () => conversations, recordHandoff })).toBe(0);
  });
});
