import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Msg } from '../../src/providers/msg.js';
import type { ConversationSegment, ManagedSession } from '../../src/records/types.js';

// The 2026-12-14 16:52 send 「好」 (session events on quasar's dev host):
// sent from the app mid-reply at 08:52:15.935Z; at 08:52:27.909Z the
// poller saw 「好」 in the box two polls in a row with no user record and
// pressed Enter (send_resubmitted); Claude Code wrote the user record
// 「好」 at 08:52:31.522Z (promptSource typed) and replied from 08:52:50;
// but at 08:52:35.433Z the poller still read 「好」 in the box, found the
// user record now there, and settled it as cancelled (send_cancelled, via
// terminal, cleared: false — the box couldn't be emptied of it, so what
// was read was likely not the editable box). The chat said
// 「回覆開始前就停止了，這些訊息沒有送出」 for a message that went in.
// Fixed (docs/plans/chat-notices.md 步驟 3): a user record written after
// the poller's own Enter is that Enter's delivery, and a send the box
// can't be emptied of is never settled as cancelled.
// Stood in for as in cancelledSendPoll.test.ts.
let box: string | null = null;
const sendKey = vi.fn(async (..._args: unknown[]) => {});
// What happened: clearing never emptied what was read as the box.
const clearInputBox = vi.fn(async (..._args: unknown[]) => false);
const events: { action: string; result?: string }[] = [];
vi.mock('../../src/multiplexer/index.js', () => ({ sendKey: (...args: unknown[]) => sendKey(...args) }));
vi.mock('../../src/sync/inputBox.js', () => ({
  readsInputBox: (runtime: { inputBox?: unknown } | undefined) => !!runtime?.inputBox,
  readInputBox: async () => box,
  clearInputBox: (...args: unknown[]) => clearInputBox(...args),
  sleep: async () => {},
}));
vi.mock('../../src/records/session-events.js', () => ({ recordSessionEvent: async (event: { action: string; result?: string }) => { events.push(event); } }));
vi.mock('../../src/sync/turnEffects.js', () => ({ applyTurnEffects: async (session: ManagedSession) => session }));
vi.mock('../../src/registry/index.js', () => ({ getSession: async () => null }));

const { noticeCancelledWhileReplying, __resetForTests } = await import('../../src/sync/cancelledSend.js');
const { claudeCodeRuntime } = await import('../../src/runtimes/claude-code.js');
const { onSignal } = await import('../../src/signals/index.js');

const SENT_AT = '2026-12-14T08:52:15.935Z';
const BEFORE: Msg[] = [
  { role: 'user', text: '剩下還沒完成的部分呢？請持續完成不要停', ts: '2026-12-14T08:45:02.440Z' },
  { role: 'assistant', text: '我繼續往下做了。', ts: '2026-12-14T08:51:40.000Z' },
];
// The user record Claude Code wrote 3.6 s after the Enter the poller pressed.
const AFTER_ENTER: Msg[] = [...BEFORE, { role: 'user', text: '好', ts: '2026-12-14T08:52:31.522Z' }];

const session = { id: 's1', tmuxName: 'hestia-dev-s1', status: 'ready', turnPhase: 'replying', conversations: [] } as unknown as ManagedSession;
const conversation = { id: 'c1', lastUserMessageText: '好', lastUserMessageAt: SENT_AT, unconfirmedSends: [] } as unknown as ConversationSegment;
const poll = (messages: readonly Msg[], at: string) => noticeCancelledWhileReplying(session, conversation, claudeCodeRuntime, async () => messages, Date.parse(at));

beforeEach(() => {
  __resetForTests();
  box = '好'; events.length = 0;
  sendKey.mockClear(); clearInputBox.mockClear();
});

describe('noticeCancelledWhileReplying — a short send the poller\'s own Enter delivered', () => {
  it('presses Enter once for 「好」 still in the box with no user record (as it did at 08:52:27)', async () => {
    expect(await poll(BEFORE, '2026-12-14T08:52:27.100Z')).toBe(false);
    expect(await poll(BEFORE, '2026-12-14T08:52:27.909Z')).toBe(false);
    expect(events.map((event) => event.action)).toEqual(['send_resubmitted']);
  });

  it('does not take it as cancelled once its user record shows up after that Enter', async () => {
    await poll(BEFORE, '2026-12-14T08:52:27.100Z');
    await poll(BEFORE, '2026-12-14T08:52:27.909Z');
    await poll(AFTER_ENTER, '2026-12-14T08:52:34.600Z');
    expect(await poll(AFTER_ENTER, '2026-12-14T08:52:35.433Z')).toBe(false);
    expect(await poll(AFTER_ENTER, '2026-12-14T08:52:36.300Z')).toBe(false);
    expect(await poll(AFTER_ENTER, '2026-12-14T08:52:37.100Z')).toBe(false);
    expect(sendKey).toHaveBeenCalledOnce();
    expect(clearInputBox).not.toHaveBeenCalled();
    expect(events.map((event) => event.action)).toEqual(['send_resubmitted']);
  });

  it('tells the notice log only of that Enter', async () => {
    const heard: unknown[] = [];
    const off = onSignal((signal) => heard.push(signal));
    await poll(BEFORE, '2026-12-14T08:52:27.100Z');
    await poll(BEFORE, '2026-12-14T08:52:27.909Z');
    await poll(AFTER_ENTER, '2026-12-14T08:52:34.600Z');
    await poll(AFTER_ENTER, '2026-12-14T08:52:35.433Z');
    off();
    expect(heard).toEqual([expect.objectContaining({ type: 'send', stage: 'resubmitted', sentAt: SENT_AT, text: '好' })]);
  });
});

describe('noticeCancelledWhileReplying — a take-back the box can\'t be emptied of', () => {
  // Its user record written right after it was sent, as a send the CLI
  // took back leaves: no Enter pressed, read as cancelled; but the box
  // can't be emptied of 「好」.
  const TAKEN: Msg[] = [...BEFORE, { role: 'user', text: '好', ts: '2026-12-14T08:52:16.100Z' }];

  it('leaves it tracked instead of offering it back, and does not try again', async () => {
    const heard: unknown[] = [];
    const off = onSignal((signal) => heard.push(signal));
    await poll(TAKEN, '2026-12-14T08:52:27.100Z');
    expect(await poll(TAKEN, '2026-12-14T08:52:27.909Z')).toBe(false);
    await poll(TAKEN, '2026-12-14T08:52:28.700Z');
    expect(await poll(TAKEN, '2026-12-14T08:52:29.500Z')).toBe(false);
    off();
    expect(sendKey).not.toHaveBeenCalled();
    expect(clearInputBox).toHaveBeenCalledOnce();
    expect(events).toEqual([expect.objectContaining({ action: 'send_cancelled', result: 'box_not_cleared' })]);
    expect(heard).toEqual([]);
  });
});
