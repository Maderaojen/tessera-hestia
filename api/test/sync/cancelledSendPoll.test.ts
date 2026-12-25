import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Msg } from '../../src/providers/msg.js';
import type { ConversationSegment, ManagedSession } from '../../src/records/types.js';

// The poller's look at a replying, idle pane whose box still holds the
// app's send (noticeCancelledWhileReplying). Only tmux, the box reading, the
// registry writes and the event log are stood in for.
let box: string | null = null;
const sendKey = vi.fn(async (..._args: unknown[]) => {});
const clearInputBox = vi.fn(async (..._args: unknown[]) => { box = ''; return true; });
const events: { action: string; detail?: Record<string, unknown> }[] = [];
const turnEvents: string[] = [];
vi.mock('../../src/multiplexer/index.js', () => ({ sendKey: (...args: unknown[]) => sendKey(...args) }));
vi.mock('../../src/sync/inputBox.js', () => ({
  readsInputBox: (runtime: { inputBox?: unknown } | undefined) => !!runtime?.inputBox,
  readInputBox: async () => box,
  clearInputBox: (...args: unknown[]) => clearInputBox(...args),
  sleep: async () => {},
}));
vi.mock('../../src/records/session-events.js', () => ({
  recordSessionEvent: async (event: { action: string; detail?: Record<string, unknown> }) => { events.push(event); },
}));
vi.mock('../../src/sync/turnEffects.js', () => ({
  applyTurnEffects: async (session: ManagedSession, _conversation: unknown, effects: { type: string }[]) => {
    turnEvents.push(...effects.map((effect) => effect.type));
    return session;
  },
}));
vi.mock('../../src/registry/index.js', () => ({ getSession: async () => null }));

const { noticeCancelledWhileReplying, sendReachedTranscript, __resetForTests } = await import('../../src/sync/cancelledSend.js');
const { claudeCodeRuntime } = await import('../../src/runtimes/claude-code.js');

// The 2026-11-02 18:05 send: text and an upload path, pasted, its Enter lost.
const SENT_AT = '2026-11-02T10:05:41.812Z';
const SENT = '這個區塊有時候會消失，是什麼原因？\n\n/Users/jen-mbpr/.config/madera/hestia-dev/uploads/b5f45274-9e6f-48ab-bb3e-6d7328f09eca/c58d6c40-d057-4a63-84b3-ed5ea3c8e9f7.png';
const BEFORE: Msg[] = [
  { role: 'user', text: '先前的問題', ts: '2026-11-02T09:10:00.000Z' },
  { role: 'assistant', text: '先前的回覆', ts: '2026-11-02T09:19:31.881Z' },
];
const NOW = Date.parse(SENT_AT) + 6_000;

const session = { id: 's1', tmuxName: 'hestia-dev-s1', status: 'ready', turnPhase: 'replying', conversations: [] } as unknown as ManagedSession;
const conversation = { id: 'c1', lastUserMessageText: SENT, lastUserMessageAt: SENT_AT, unconfirmedSends: [] } as unknown as ConversationSegment;
const poll = (messages: readonly Msg[], now = NOW) => noticeCancelledWhileReplying(session, conversation, claudeCodeRuntime, async () => messages, now);

beforeEach(() => {
  __resetForTests();
  box = null; events.length = 0; turnEvents.length = 0;
  sendKey.mockClear(); clearInputBox.mockClear();
});

describe('noticeCancelledWhileReplying', () => {
  it('presses Enter for a send that never reached the transcript, instead of emptying the box', async () => {
    box = SENT;
    expect(await poll(BEFORE)).toBe(false);
    expect(await poll(BEFORE, NOW + 800)).toBe(false);
    expect(sendKey.mock.calls).toEqual([['hestia-dev-s1', 'Enter']]);
    expect(clearInputBox).not.toHaveBeenCalled();
    expect(events.map((event) => event.action)).toEqual(['send_resubmitted']);
    expect(turnEvents).toEqual([]);
  });

  it('offers it back once that Enter did not take it either, so nothing waits on it for good', async () => {
    box = SENT;
    await poll(BEFORE);
    await poll(BEFORE, NOW + 800);
    expect(await poll(BEFORE, NOW + 1_600)).toBe(false);
    expect(await poll(BEFORE, NOW + 2_400)).toBe(true);
    expect(sendKey).toHaveBeenCalledOnce();
    expect(clearInputBox).toHaveBeenCalledOnce();
    expect(events.map((event) => event.action)).toEqual(['send_resubmitted', 'send_cancelled']);
  });

  it('still takes a send the CLI took back (its user record there, the text back in the box) as cancelled', async () => {
    box = SENT;
    const taken = [...BEFORE, { role: 'user' as const, text: SENT, ts: '2026-11-02T10:05:41.900Z' }];
    expect(await poll(taken)).toBe(false);
    expect(await poll(taken, NOW + 800)).toBe(true);
    expect(sendKey).not.toHaveBeenCalled();
    expect(events.map((event) => event.action)).toEqual(['send_cancelled']);
  });

  it('does nothing while the box is empty', async () => {
    box = '';
    expect(await poll(BEFORE)).toBe(false);
    expect(await poll(BEFORE, NOW + 800)).toBe(false);
    expect(sendKey).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});

describe('sendReachedTranscript', () => {
  it('finds the send\'s user record from its time on, not an older message with the same words', () => {
    expect(sendReachedTranscript(BEFORE, SENT, SENT_AT)).toBe(false);
    expect(sendReachedTranscript([{ role: 'user', text: SENT, ts: '2026-11-02T08:00:00.000Z' }], SENT, SENT_AT)).toBe(false);
    expect(sendReachedTranscript([{ role: 'user', text: SENT, ts: '2026-11-02T10:06:30.098Z' }], SENT, SENT_AT)).toBe(true);
  });
});
