import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetNoticesForTests, keepNotice } from '../../src/push/notices.js';
import { answerNotice, type NoticeActionDeps } from '../../src/services/noticeActions.js';
import type { ManagedSession } from '../../src/records/types.js';

// Answering a notice from the notification:
// the same answers the chat's buttons and composer give, once per notice,
// only while the CLI still waits on what it was about.

const option = (number: number, label: string, amendable = false) => ({ number, label, description: null, freeText: false, amendable, checked: null });
const permission = { kind: 'permission' as const, title: 'Bash command', detail: 'rm -rf build', options: [option(1, 'Yes'), option(2, 'Yes, always'), option(3, 'No', true)], multiSelect: false, steps: null };

function waiting(promptId = 'pane:abc', screen: object = permission): ManagedSession {
  return {
    id: 's1', status: 'ready', turnPhase: 'awaiting_approval',
    pendingInteraction: { kind: 'tool_permission', toolUseId: promptId, toolName: 'Bash', input: null, detectedAt: '', screen },
  } as unknown as ManagedSession;
}

function deps(session: ManagedSession | null): NoticeActionDeps & { [K in keyof NoticeActionDeps]: ReturnType<typeof vi.fn> } {
  return {
    getSession: vi.fn(async () => session),
    answerInteraction: vi.fn(async () => ({ kind: 'done' as const, outcome: 'answered' as const, session: session! })),
    gate: vi.fn(async (s: ManagedSession) => ({ ok: true as const, session: s, runtime: undefined })),
    send: vi.fn(async () => undefined),
  } as never;
}

const message = { title: 'app', body: 'Claude Code 在等你確認', url: '/session/s1', tag: 's1:approval' };
const approval = (actions: ('allow' | 'deny' | 'reply')[] = ['allow', 'deny', 'reply']) => keepNotice(message, 'session.approval', { sessionId: 's1', promptId: 'pane:abc', actions });

afterEach(() => __resetNoticesForTests());

describe('answerNotice', () => {
  it('allows with the first option and denies with the last, as the chat\'s buttons do', async () => {
    const d = deps(waiting());
    expect(await answerNotice(approval(), { action: 'allow', requestId: 'tap-0001' }, d)).toBe('done');
    expect(d.answerInteraction).toHaveBeenLastCalledWith('s1', { promptId: 'pane:abc', option: 1 });
    expect(await answerNotice(approval(), { action: 'deny', requestId: 'tap-0002' }, d)).toBe('done');
    expect(d.answerInteraction).toHaveBeenLastCalledWith('s1', { promptId: 'pane:abc', option: 3 });
  });

  it('sends a reply to a confirmation as the note with its No, on one line', async () => {
    const d = deps(waiting());
    expect(await answerNotice(approval(), { action: 'reply', text: ' use\n trash instead ', requestId: 'tap-0001' }, d)).toBe('done');
    expect(d.answerInteraction).toHaveBeenCalledWith('s1', { promptId: 'pane:abc', option: 3, text: 'use trash instead' });
  });

  it('answers a notice once: the same tap again gets the same answer, another tap is refused', async () => {
    const d = deps(waiting());
    const id = approval();
    expect(await answerNotice(id, { action: 'allow', requestId: 'tap-0001' }, d)).toBe('done');
    expect(await answerNotice(id, { action: 'allow', requestId: 'tap-0001' }, d)).toBe('done');
    expect(await answerNotice(id, { action: 'deny', requestId: 'tap-0002' }, d)).toBe('answered');
    expect(d.answerInteraction).toHaveBeenCalledTimes(1);
  });

  it('runs a tap sent twice at once only once', async () => {
    const d = deps(waiting());
    const id = approval();
    const both = await Promise.all([
      answerNotice(id, { action: 'allow', requestId: 'tap-0001' }, d),
      answerNotice(id, { action: 'allow', requestId: 'tap-0001' }, d),
    ]);
    expect(both).toEqual(['done', 'done']);
    expect(d.answerInteraction).toHaveBeenCalledTimes(1);
  });

  it('refuses once the CLI no longer waits on that prompt, sending nothing', async () => {
    const elsewhere = deps(waiting('pane:next'));
    expect(await answerNotice(approval(), { action: 'allow', requestId: 'tap-0001' }, elsewhere)).toBe('resolved');
    const gone = deps({ id: 's1', pendingInteraction: null } as unknown as ManagedSession);
    expect(await answerNotice(approval(), { action: 'allow', requestId: 'tap-0001' }, gone)).toBe('resolved');
    expect(elsewhere.answerInteraction).not.toHaveBeenCalled();
    expect(gone.answerInteraction).not.toHaveBeenCalled();
    // The screen changed under the answer.
    const changed = deps(waiting());
    changed.answerInteraction.mockResolvedValueOnce({ kind: 'done', outcome: 'changed', session: waiting() });
    const id = approval();
    expect(await answerNotice(id, { action: 'allow', requestId: 'tap-0001' }, changed)).toBe('resolved');
    // Nothing reached the CLI: another tap may try.
    expect(await answerNotice(id, { action: 'deny', requestId: 'tap-0002' }, changed)).toBe('done');
  });

  it('holds a notice whose answer couldn\'t be confirmed: something may have been typed', async () => {
    const d = deps(waiting());
    d.answerInteraction.mockResolvedValueOnce({ kind: 'done', outcome: 'unsure', session: waiting() });
    const id = approval();
    expect(await answerNotice(id, { action: 'allow', requestId: 'tap-0001' }, d)).toBe('unconfirmed');
    expect(await answerNotice(id, { action: 'deny', requestId: 'tap-0002' }, d)).toBe('answered');
  });

  it('refuses an action the notice doesn\'t take, an empty reply, and a lapsed notice', async () => {
    const d = deps(waiting());
    expect(await answerNotice(approval(['allow', 'deny']), { action: 'reply', text: 'hi', requestId: 'tap-0001' }, d)).toBe('unavailable');
    expect(await answerNotice(approval(), { action: 'reply', text: '  ', requestId: 'tap-0001' }, d)).toBe('unavailable');
    expect(await answerNotice(keepNotice(message, 'session.stalled'), { action: 'allow', requestId: 'tap-0001' }, d)).toBe('unavailable');
    expect(await answerNotice('lapsed', { action: 'allow', requestId: 'tap-0001' }, d)).toBe('not_found');
    expect(d.answerInteraction).not.toHaveBeenCalled();
  });

  it('types a reply to a question into its free-text row', async () => {
    const question = { kind: 'question', title: 'Which?', detail: null, options: [option(1, 'A'), { ...option(2, ''), freeText: true }], multiSelect: false, steps: null };
    const d = deps(waiting('pane:abc', question));
    expect(await answerNotice(approval(['reply']), { action: 'reply', text: 'B, please', requestId: 'tap-0001' }, d)).toBe('done');
    expect(d.answerInteraction).toHaveBeenCalledWith('s1', { promptId: 'pane:abc', option: 2, text: 'B, please' });
  });

  describe('after a finished reply', () => {
    const finished = (createdAt: number) => keepNotice({ ...message, tag: 's1:reply' }, 'session.finished', { sessionId: 's1', promptId: null, actions: ['reply'] }, createdAt);
    // The notices are made at fixed times; the clock is set just after them,
    // so they are still kept (PUSH_NOTICE_TTL_MS) whatever day it runs.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-13T09:15:00Z'));
    });
    afterEach(() => vi.useRealTimers());

    it('sends the reply as the next message, through the composer\'s gate', async () => {
      const idle = { id: 's1', status: 'ready', lastUserMessageAt: '2026-11-13T09:00:00Z' } as unknown as ManagedSession;
      const d = deps(idle);
      expect(await answerNotice(finished(Date.parse('2026-11-13T09:05:00Z')), { action: 'reply', text: 'now the tests', requestId: 'tap-0001' }, d)).toBe('done');
      expect(d.gate).toHaveBeenCalledWith(idle, expect.any(Object), { force: false });
      expect(d.send).toHaveBeenCalledWith(idle, undefined, 'now the tests');
    });

    it('refuses once a message was sent since, and when the CLI can\'t take one now', async () => {
      const moved = deps({ id: 's1', lastUserMessageAt: '2026-11-13T09:10:00Z' } as unknown as ManagedSession);
      expect(await answerNotice(finished(Date.parse('2026-11-13T09:05:00Z')), { action: 'reply', text: 'x', requestId: 'tap-0001' }, moved)).toBe('resolved');
      const asking = deps({ id: 's1', lastUserMessageAt: null } as unknown as ManagedSession);
      asking.gate.mockResolvedValueOnce({ ok: false, status: 409, code: 'interaction_pending', message: '' });
      expect(await answerNotice(finished(Date.now()), { action: 'reply', text: 'x', requestId: 'tap-0001' }, asking)).toBe('unconfirmed');
      const ended = deps({ id: 's1', lastUserMessageAt: null } as unknown as ManagedSession);
      ended.gate.mockResolvedValueOnce({ ok: false, status: 409, code: 'session_dead', message: '' });
      expect(await answerNotice(finished(Date.now()), { action: 'reply', text: 'x', requestId: 'tap-0001' }, ended)).toBe('resolved');
      expect(moved.send).not.toHaveBeenCalled();
      expect(asking.send).not.toHaveBeenCalled();
    });
  });
});
