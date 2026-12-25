import { describe, expect, it } from 'vitest';
import { conversationsChangeOf, conversationsOf } from '../../src/module-host/conversations.js';
import { turnsFingerprint, type ConversationSegment, type ManagedSession } from '../../src/records/types.js';

// The sessions' conversations as a module reads them (ModuleHost.conversations;
// the recaps were the first to, these checks came with them).

function segment(id: string, patch: Partial<ConversationSegment> = {}): ConversationSegment {
  return {
    id, sequence: 1, kind: 'cli', provider: 'codex', runtimeId: 'codex-cli', launchProfile: null, providerSessionId: null,
    startedAt: '2026-10-05T01:00:00.000Z', endedAt: null, startReason: 'launch', endReason: null,
    transcript: { state: 'resolved', file: null, identity: null }, lastUserMessageAt: null, lastUserMessageText: null,
    deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns: [], ...patch,
  };
}

function session(patch: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 's1', tmuxName: 'hestia-s1', cwd: '/p', projectId: 'p1', alias: null, createdAt: '2026-10-05T01:00:00.000Z',
    provider: 'codex', providerSessionId: null, providerSessionFile: null, providerLaunchedAt: null, status: 'ready', turnPhase: 'idle',
    lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, lastError: null, pendingInteraction: null,
    turns: [], turnsSourceFile: null, activeConversationId: 'c2',
    conversations: [segment('c1', { sequence: 1, endedAt: '2026-10-05T02:00:00.000Z' }), segment('c2', { sequence: 2 })],
    ...patch,
  };
}


describe('conversationsOf', () => {
  it('names each conversation\'s recap and its session', () => {
    expect(conversationsOf(session())).toEqual([
      expect.objectContaining({ sessionId: 's1', tmuxName: 'hestia-s1', projectId: 'p1', conversationId: 'c1', provider: 'codex', sequence: 1, replying: false, trashed: false }),
      expect.objectContaining({ conversationId: 'c2', sequence: 2, replying: false }),
    ]);
  });

  it('only the active conversation of a running CLI writing a reply is replying', () => {
    expect(conversationsOf(session({ turnPhase: 'replying' })).map((c) => c.replying)).toEqual([false, true]);
    expect(conversationsOf(session({ turnPhase: 'replying', status: 'dead' })).map((c) => c.replying)).toEqual([false, false]);
  });

  it('tells whether the turn being replied to is stored yet, from when it was sent', () => {
    const at = (time: string) => `2026-10-05T${time}:00.000Z`;
    const stored = (time: string) => ({ index: 1, user: { text: '第 1 輪', at: at(time) }, assistant: { text: '好', at: at(time) } });
    const replyingTo = (lastTurnAt: string, sentAt: string | null) => conversationsOf(session({
      turnPhase: 'replying',
      conversations: [segment('c2', { sequence: 2, turns: [stored(lastTurnAt)], lastUserMessageAt: sentAt ? at(sentAt) : null })],
    }))[0];
    // Sent at 10:05, the last stored turn from 10:00: not imported yet.
    expect(replyingTo('10:00', '10:05')).toMatchObject({ replying: true, replyingTurnStored: false });
    expect(replyingTo('10:05', '10:05')).toMatchObject({ replying: true, replyingTurnStored: true });
    // No send time to tell by: as before, the last turn is the one being written.
    expect(replyingTo('10:00', null)).toMatchObject({ replying: true, replyingTurnStored: true });
    expect(conversationsOf(session())[1]).not.toHaveProperty('replyingTurnStored');
  });

  it('says how each started and ended, what it was launched on and the handoff it came from', () => {
    const handoff = { handoffId: 'h1', briefFile: '.hestia/handoffs/x.md' } as ConversationSegment['handoff'];
    const [first, second] = conversationsOf(session({ conversations: [
      segment('c1', { endReason: 'provider_switch' }),
      segment('c2', { sequence: 2, startReason: 'provider_switch', handoff, launchProfile: { id: 'native:codex', provider: 'codex', source: 'native', permissionMode: 'yolo' } as ConversationSegment['launchProfile'] }),
    ] }));
    expect(first).toMatchObject({ startReason: 'launch', endReason: 'provider_switch', launch: null, handoff: null });
    expect(second).toMatchObject({ startReason: 'provider_switch', endReason: null, launch: { profileId: 'native:codex', permissionMode: 'yolo' }, handoff });
  });

  it('marks a session in the trash', () => {
    expect(conversationsOf(session({ deletedAt: '2026-10-05T03:00:00.000Z' } as Partial<ManagedSession>)).every((c) => c.trashed)).toBe(true);
  });
});

describe('conversationsChangeOf', () => {
  const turn = (index: number) => ({ index, user: { text: `第 ${index} 輪`, at: null }, assistant: { text: '好', at: null } });

  it('a deleted session is only its id', () => {
    expect(conversationsChangeOf('s1', { type: 'deleted' })).toEqual({ sessionId: 's1', type: 'deleted' });
  });

  it('names the active conversation, the one a reply is being written in, and each one\'s turns', () => {
    const c2Turns = [turn(0)];
    const changed = session({ turnPhase: 'replying', conversations: [segment('c1'), segment('c2', { sequence: 2, turns: c2Turns })] });
    expect(conversationsChangeOf('s1', { type: 'update', session: changed })).toEqual({
      sessionId: 's1', type: 'update', activeConversationId: 'c2', replyingConversationId: 'c2',
      fingerprints: { c1: turnsFingerprint([]), c2: turnsFingerprint(c2Turns) },
    });
    expect(conversationsChangeOf('s1', { type: 'restored', session: session() })).toMatchObject({ type: 'restored', replyingConversationId: null });
  });
});
