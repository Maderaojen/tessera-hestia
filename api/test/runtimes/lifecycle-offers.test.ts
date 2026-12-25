import { describe, expect, it } from 'vitest';
import type { ConversationSegment, ManagedSession } from '../../src/records/types.js';
import { continueDecision, lifecycleOffers, toOffer } from '../../src/runtimes/lifecycle-offers.js';
import { toSessionDto } from '../../src/session-dto/index.js';

// The one rule for what of a session's lifecycle is offered: each row a
// record, and the offers the app gets for it.

const SID = 'a13782f4-715f-4abc-9233-2207319a1234';
const PROFILE = { id: 'native:claude', provider: 'claude' as const, runtimeId: 'claude-code' as const, source: 'native' as const, home: '/h', conversationRoot: '/h/projects', delegate: { kind: 'native' as const, executable: 'claude' } };

function conversation(overrides: Partial<ConversationSegment> = {}): ConversationSegment {
  return {
    id: 'c1', sequence: 1, kind: 'cli', provider: 'claude', runtimeId: 'claude-code', launchProfile: PROFILE, providerSessionId: SID,
    startedAt: '2026-01-01T00:00:00Z', endedAt: null, startReason: 'launch', endReason: null,
    transcript: { state: 'resolved', identity: 'pinned_id', file: `/h/projects/p/${SID}.jsonl` },
    lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null,
    turns: [{ index: 1, user: { text: 'hi', at: 'u' }, assistant: { text: 'hello', at: 'a' } }],
    ...overrides,
  } as ConversationSegment;
}

function session(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 's', tmuxName: 'hestia-s', cwd: '/w', projectId: 'p', alias: null, createdAt: '2026-01-01T00:00:00Z',
    provider: 'claude', runtimeId: 'claude-code', providerSessionId: SID, providerSessionFile: null, providerLaunchedAt: null,
    status: 'ready', turnPhase: 'idle', lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null,
    lastError: null, pendingInteraction: null, turns: [], turnsSourceFile: null,
    launchProfile: PROFILE, activeConversationId: 'c1', conversations: [conversation()],
    ...overrides,
  };
}

const ended = conversation({ id: 'c0', sequence: 0, endedAt: '2026-01-01T00:30:00Z', endReason: 'clear' });
const clearAttempt = { attemptId: 'a', conversationId: 'c1', newProviderSessionId: null, launchArgv: [], startedAt: 't', previousStatus: 'ready' as const, phase: 'waiting_exit' as const, launchStartedAt: null };
const inProgress = (pending: string) => ({ state: 'blocked', code: 'transition_in_progress', params: { pending } });

describe('lifecycleOffers', () => {
  it.each<[string, ManagedSession, ReturnType<typeof lifecycleOffers>]>([
    ['a running CLI: a new conversation or closing ends it',
      session(),
      { continueActive: { state: 'hidden' }, newConversation: { state: 'confirm', reason: 'leave_running' }, close: { state: 'confirm', reason: 'leave_running' } }],
    ['an ended tmux: continued; nothing to clear or close',
      session({ status: 'dead', turnPhase: undefined }),
      { continueActive: { state: 'ready' }, newConversation: { state: 'blocked', code: 'session_dead' }, close: { state: 'hidden' } }],
    ['a /clear under way',
      session({ status: 'launching', clearPending: clearAttempt }),
      { continueActive: { state: 'hidden' }, newConversation: inProgress('new_conversation'), close: inProgress('new_conversation') } as never],
    ['a switch under way',
      session({ status: 'launching', clearPending: { ...clearAttempt, targetConversationId: 'c0' }, conversations: [ended, conversation()] }),
      { continueActive: { state: 'hidden' }, newConversation: inProgress('switch'), close: inProgress('switch') } as never],
    ['an ended tmux whose old recovery (before 2026-12-13) is still in flight',
      session({ status: 'launching', resumePending: { attemptId: 'r', conversationId: 'c1', startedAt: 't' } }),
      { continueActive: { state: 'hidden' }, newConversation: inProgress('starting'), close: inProgress('starting') } as never],
    ['a shell whose CLI exited: nothing to continue as the active one, closing ends no CLI',
      session({ status: 'idle', provider: null, activeConversationId: null, conversations: [ended] }),
      { continueActive: { state: 'hidden' }, newConversation: { state: 'hidden' }, close: { state: 'ready' } }],
    ['a terminal session',
      session({ sessionKind: 'terminal', status: 'idle', provider: null, activeConversationId: null, conversations: [] }),
      { continueActive: { state: 'hidden' }, newConversation: { state: 'hidden' }, close: { state: 'ready' } }],
    ['a closed branch line: only its record is left',
      session({ status: 'dead', spawnClosedAt: '2026-01-02T00:00:00Z' }),
      { continueActive: { state: 'hidden' }, newConversation: { state: 'blocked', code: 'session_dead' }, close: { state: 'hidden' } }],
    ['an ended tmux whose record names another CLI than its conversation',
      session({ status: 'dead', providerSessionId: 'other' }),
      { continueActive: { state: 'blocked', code: 'recovery_record_incomplete' }, newConversation: { state: 'blocked', code: 'session_dead' }, close: { state: 'hidden' } }],
    ['an ended tmux whose conversation never started, at a launch screen',
      session({ status: 'dead', startupPrompt: { kind: 'workspace_trust', detectedAt: 't' }, conversations: [conversation({ transcript: { state: 'pending', identity: null, file: null }, turns: [] })] }),
      { continueActive: { state: 'blocked', code: 'conversation_not_started', params: { stoppedAt: 'launch_screen' } }, newConversation: { state: 'blocked', code: 'session_dead' }, close: { state: 'hidden' } }],
    ['a CLI at its launch screen: a new conversation would answer it',
      session({ startupPrompt: { kind: 'workspace_trust', detectedAt: 't' } }),
      { continueActive: { state: 'hidden' }, newConversation: { state: 'blocked', code: 'startup_prompt_pending' }, close: { state: 'confirm', reason: 'leave_running' } }],
    ['a CLI asking for a permission',
      session({ pendingInteraction: { kind: 'permission' } as never }),
      { continueActive: { state: 'hidden' }, newConversation: { state: 'blocked', code: 'interaction_pending' }, close: { state: 'confirm', reason: 'leave_running' } }],
  ])('%s', (_, record, offers) => {
    expect(lifecycleOffers(record)).toEqual(offers);
  });
});

describe('continuing one conversation', () => {
  it.each<[string, ManagedSession, ConversationSegment, ReturnType<typeof toOffer>]>([
    ['an earlier one while a CLI runs: ends that CLI', session({ conversations: [ended, conversation()] }), ended, { state: 'confirm', reason: 'leave_running' }],
    ['an earlier one from a shell', session({ status: 'idle', provider: null, activeConversationId: null, conversations: [ended] }), ended, { state: 'ready' }],
    ['the one running', session(), conversation(), { state: 'blocked', code: 'conversation_running' }],
    ['one whose transcript was never verified', session({ status: 'dead' }), conversation({ transcript: { state: 'not_found', identity: null, file: null } }), { state: 'blocked', code: 'resume_transcript_unverified' }],
    ['one of a runtime that cannot reopen one: shown with its reason', session({ status: 'dead' }), conversation({ id: 'cx', runtimeId: 'legacy-unknown' as never, endedAt: 't' }), { state: 'blocked', code: 'resume_unsupported', params: { provider: 'claude' } }],
  ])('%s', (_, record, target, offer) => {
    expect(toOffer(continueDecision(record, target))).toEqual(offer);
  });

  it('offers the running one only as a restart (terminal/cli-restart.ts), which ends it', () => {
    expect(toOffer(continueDecision(session(), conversation(), { restart: true }))).toEqual({ state: 'confirm', reason: 'leave_running' });
    expect(toOffer(continueDecision(session({ status: 'dead' }), conversation(), { restart: true }))).toEqual({ state: 'hidden' });
  });
});

describe('the session DTO', () => {
  it('sends the offers, and the deprecated recoverable and resumeBlocked derived from them', () => {
    const dead = toSessionDto(session({ status: 'dead' }));
    expect(dead.offers?.continueActive).toEqual({ state: 'ready' });
    expect(dead.recoverable).toBe(true);
    expect(dead.conversations[0]).toMatchObject({ offers: { continue: { state: 'ready' } }, resumeBlocked: null, resumeBlockedReason: null });

    const running = toSessionDto(session());
    expect(running.recoverable).toBe(false);
    // A passing state of the session, not the conversation's own: old clients never saw it.
    expect(running.conversations[0]).toMatchObject({ offers: { continue: { state: 'blocked', code: 'conversation_running' } }, resumeBlocked: null });

    const unverified = toSessionDto(session({ status: 'dead', conversations: [conversation({ transcript: { state: 'not_found', identity: null, file: null } })] }));
    expect(unverified.recoverable).toBe(false);
    expect(unverified.conversations[0]?.resumeBlocked).toEqual({ code: 'resume_transcript_unverified' });
    expect(unverified.conversations[0]?.resumeBlockedReason).toEqual(expect.any(String));
  });
});
