import { describe, expect, it, vi } from 'vitest';
import { FINISHED_PUSH_DELAY_MS } from '../src/config.js';
import { DELEGATION_MESSAGES, hestiaNoticeText } from '../src/contract/index.js';
import { notificationFor, startNotifications } from '../src/notifications/index.js';
import * as sessionStream from '../src/streams/session-stream.js';
import type { ManagedSession } from '../src/records/types.js';

// The stored record, as the session events carry it; the phase and
// activity come from it as the session DTO's do (records/types.ts).
const messageFor = (...args: Parameters<typeof notificationFor>) => notificationFor(...args)?.message ?? null;
const session = (overrides: Partial<ManagedSession>): ManagedSession => ({
  id: 's1', cwd: '/work/app', alias: null, provider: 'claude', runtimeId: 'claude-code', status: 'ready', turnPhase: 'idle',
  ...overrides,
} as ManagedSession);

describe('notificationFor', () => {
  it('says a reply finished when the transcript ends the turn', () => {
    const message = messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle', turnEndedBy: 'transcript' }));
    expect(message).toEqual({ title: 'app', body: 'Claude Code 做完了', url: '/session/s1', tag: 's1:reply' });
    // A CLI whose transcript can't say "done": a quiet transcript is all there is.
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle', turnEndedBy: 'quiescence' }))?.body).toBe('Claude Code 做完了');
  });

  it('does not say a reply finished when the transcript never said so', () => {
    // The pane looked idle while the transcript was mid-turn (a long tool
    // run): most such turns are reopened seconds later.
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle', turnEndedBy: 'pane' }))).toBeNull();
    // The user ended it themselves.
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle', turnEndedBy: 'stop' }))).toBeNull();
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle', turnEndedBy: 'manual_resume' }))).toBeNull();
    // Nothing recorded why.
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle' }))).toBeNull();
  });

  it('asks for attention when the CLI starts waiting for a confirmation, once', () => {
    const waiting = session({ alias: '大架構', turnPhase: 'awaiting_approval' });
    expect(messageFor({ phase: 'replying', activity: 'busy' }, waiting)?.body).toBe('Claude Code 等你回覆');
    expect(messageFor({ phase: 'awaiting_approval', activity: 'awaiting_approval' }, waiting)).toBeNull();
  });

  it('says what each notice is about, and how long a finished turn took', () => {
    const at = Date.parse('2026-10-25T10:00:00Z');
    const done = notificationFor({ phase: 'replying', activity: 'busy' }, session({
      turnPhase: 'idle', turnEndedBy: 'transcript', lastUserMessageAt: '2026-10-25T09:55:00Z',
    }), at);
    expect(done?.notice).toEqual({ event: 'session.finished', sessionId: 's1', turnMs: 5 * 60_000, answering: { sessionId: 's1', promptId: null, actions: ['reply'] } });
    // Not known when it started: no length, and so never held back for being short.
    expect(notificationFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'idle', turnEndedBy: 'transcript', lastUserMessageAt: null }), at)?.notice.turnMs).toBeNull();
    expect(notificationFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'awaiting_approval' }))?.notice).toEqual({ event: 'session.approval', sessionId: 's1' });
  });

  it('says what a confirmation can be answered with from the notification, read off the screen', () => {
    const option = (number: number, label: string, amendable = false) => ({ number, label, description: null, freeText: false, amendable, checked: null });
    const waitingOn = (screen: object) => session({
      turnPhase: 'awaiting_approval',
      pendingInteraction: { kind: 'tool_permission', toolUseId: 'pane:abc', toolName: 'Bash', input: null, detectedAt: '', screen } as ManagedSession['pendingInteraction'],
    });
    const permission = { kind: 'permission', title: 'Bash command', detail: 'rm -rf build', options: [option(1, 'Yes'), option(2, 'Yes, and don\'t ask again'), option(3, 'No', true)], multiSelect: false, steps: null };
    expect(notificationFor({ phase: 'replying', activity: 'busy' }, waitingOn(permission))?.notice).toEqual({
      event: 'session.approval', sessionId: 's1', detail: 'Bash command\nrm -rf build',
      answering: { sessionId: 's1', promptId: 'pane:abc', actions: ['allow', 'deny', 'reply'] },
    });
    // A "No" that takes no note: no reply.
    const plain = { ...permission, options: [option(1, 'Yes'), option(2, 'No')] };
    expect(notificationFor({ phase: 'replying', activity: 'busy' }, waitingOn(plain))?.notice.answering?.actions).toEqual(['allow', 'deny']);
    // A question with a row to type into takes a reply; one without, nothing.
    const question = { kind: 'question', title: 'Which?', detail: null, options: [option(1, 'A'), { ...option(2, ''), freeText: true }], multiSelect: false, steps: null };
    expect(notificationFor({ phase: 'replying', activity: 'busy' }, waitingOn(question))?.notice.answering?.actions).toEqual(['reply']);
    expect(notificationFor({ phase: 'replying', activity: 'busy' }, waitingOn({ ...question, options: [option(1, 'A')] }))?.notice.answering).toBeUndefined();
  });

  it('tells once a turn that looks stuck', () => {
    const stuck = session({ turnPhase: 'replying', stuckSince: '2026-10-25T10:00:00Z' });
    const told = notificationFor({ phase: 'replying', activity: 'busy' }, stuck);
    expect(told?.message).toMatchObject({ body: 'Claude Code 卡住了：一段時間沒有進展', tag: 's1:stalled' });
    expect(told?.notice.event).toBe('session.stalled');
    expect(notificationFor({ phase: 'replying', activity: 'busy', stalledTold: true }, stuck)).toBeNull();
  });

  it('stays quiet on a first sighting, mid-reply, or when the session ends', () => {
    expect(messageFor(undefined, session({}))).toBeNull();
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ turnPhase: 'replying', paneActivity: 'idle' }))).toBeNull();
    expect(messageFor({ phase: 'replying', activity: 'busy' }, session({ status: 'dead' }))).toBeNull();
  });
});

describe('startNotifications', () => {
  const replying = () => session({ turnPhase: 'replying' });
  const finished = () => session({ turnPhase: 'idle', turnEndedBy: 'transcript' });

  async function withNotifications(run: (send: ReturnType<typeof vi.fn>) => Promise<void>): Promise<void> {
    vi.useFakeTimers();
    const send = vi.fn(async () => {});
    const stop = startNotifications(send);
    try {
      await run(send);
    } finally {
      stop();
      vi.useRealTimers();
    }
  }

  it('says a reply finished once it has stayed finished for FINISHED_PUSH_DELAY_MS', () => withNotifications(async (send) => {
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: finished() });
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: 'Claude Code 做完了' }), expect.objectContaining({ event: 'session.finished', sessionId: 's1' }));
  }));

  it('drops the finished notice when the session goes back to work before it is due', () => withNotifications(async (send) => {
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: finished() });
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS / 2);
    sessionStream.publish('s1', { type: 'update', session: replying() });
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS * 2);
    expect(send).not.toHaveBeenCalled();
  }));

  it('drops it when the session is deleted, and stopping cancels whatever is pending', () => withNotifications(async (send) => {
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: finished() });
    sessionStream.publish('s1', { type: 'deleted' });
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS);
    expect(send).not.toHaveBeenCalled();
  }));

  it('tells a stuck turn once, however often it goes quiet again', () => withNotifications(async (send) => {
    const stuck = () => session({ turnPhase: 'replying', stuckSince: '2026-10-25T10:00:00Z' });
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: stuck() });
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: stuck() });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ tag: 's1:stalled' }), expect.objectContaining({ event: 'session.stalled' }));
    // The next turn may be told again.
    sessionStream.publish('s1', { type: 'update', session: session({ turnPhase: 'idle', turnEndedBy: 'stop' }) });
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: stuck() });
    expect(send).toHaveBeenCalledTimes(2);
  }));

  it('asks for a confirmation right away, and drops a finished notice it overtakes', () => withNotifications(async (send) => {
    sessionStream.publish('s1', { type: 'update', session: replying() });
    sessionStream.publish('s1', { type: 'update', session: finished() });
    sessionStream.publish('s1', { type: 'update', session: session({ turnPhase: 'awaiting_approval' }) });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: 'Claude Code 等你回覆' }), expect.objectContaining({ event: 'session.approval' }));
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(1);
  }));
});

// ADR 0125 (Q-T1362, 使用者：「通知太頻繁」): one message of the person's,
// one 「做完了」; Hestia's own messages and a delegate's turns don't add any.
describe('startNotifications: one finished push per message of the person\'s', () => {
  const T1 = '2026-12-15T10:00:00.000Z';
  const T2 = '2026-12-15T10:01:00.000Z';
  const T3 = '2026-12-15T10:05:00.000Z';
  const notice = hestiaNoticeText({ kind: 'ticket.check' }, '請檢查這張工單');
  const at = (id: string, text: string, sentAt: string, overrides: Partial<ManagedSession> = {}) => ({
    replying: () => session({ id, turnPhase: 'replying', lastUserMessageText: text, lastUserMessageAt: sentAt, ...overrides }),
    finished: () => session({ id, turnPhase: 'idle', turnEndedBy: 'transcript', lastUserMessageText: text, lastUserMessageAt: sentAt, ...overrides }),
    approval: () => session({ id, turnPhase: 'awaiting_approval', lastUserMessageText: text, lastUserMessageAt: sentAt, ...overrides }),
    stuck: () => session({ id, turnPhase: 'replying', stuckSince: sentAt, lastUserMessageText: text, lastUserMessageAt: sentAt, ...overrides }),
  });
  const update = (s: ManagedSession) => sessionStream.publish(s.id, { type: 'update', session: s });
  const finishedCalls = (send: ReturnType<typeof vi.fn>) => send.mock.calls.filter(([, n]) => (n as { event: string }).event === 'session.finished');

  async function withNotifications(run: (send: ReturnType<typeof vi.fn>) => Promise<void>): Promise<void> {
    vi.useFakeTimers();
    const send = vi.fn(async () => {});
    const stop = startNotifications(send);
    try {
      await run(send);
    } finally {
      stop();
      vi.useRealTimers();
    }
  }

  it('tells the end of a chain once: the person\'s message, then a turn Hestia started with a notice', () => withNotifications(async (send) => {
    const asked = at('chain', '幫我修登入', T1);
    const relayed = at('chain', notice, T2);
    update(session({ id: 'chain', turnPhase: 'idle' }));
    update(asked.replying());
    update(asked.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS / 2);
    update(relayed.replying());
    update(relayed.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS * 2);
    expect(finishedCalls(send)).toHaveLength(1);
  }));

  it('tells nothing for a turn Hestia started when the person\'s message was already told', () => withNotifications(async (send) => {
    const asked = at('told', '幫我修登入', T1);
    const relayed = at('told', notice, T2);
    update(session({ id: 'told', turnPhase: 'idle' }));
    update(asked.replying());
    update(asked.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS);
    expect(finishedCalls(send)).toHaveLength(1);
    update(relayed.replying());
    update(relayed.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS * 2);
    expect(finishedCalls(send)).toHaveLength(1);
    // The CLI going on by itself (no new message): nothing more either.
    update(relayed.replying());
    update(relayed.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS * 2);
    expect(finishedCalls(send)).toHaveLength(1);
    // The person's next message: told again.
    const next = at('told', '再看一次', T3);
    update(next.replying());
    update(next.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS);
    expect(finishedCalls(send)).toHaveLength(2);
  }));

  it('counts a message as already told when it was done before Hestia was watching', () => withNotifications(async (send) => {
    update(at('restart', '幫我修登入', T1).finished());
    const relayed = at('restart', notice, T2);
    update(relayed.replying());
    update(relayed.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS * 2);
    expect(send).not.toHaveBeenCalled();
  }));

  it('leaves a delegate\'s own turns to the delegation: no finished, no stuck; what the person types there is told', () => withNotifications(async (send) => {
    const origin = { delegationOrigin: { delegationId: 'd1', fromSessionId: 'p1', fromConversationId: 'c1' } } as Partial<ManagedSession>;
    const briefed = at('delegate', DELEGATION_MESSAGES.brief('/p/.hestia/delegations/d1/brief.md'), T1, origin);
    update(session({ id: 'delegate', turnPhase: 'idle', ...origin }));
    update(briefed.replying());
    update(briefed.stuck());
    update(briefed.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS * 2);
    expect(send).not.toHaveBeenCalled();
    // A confirmation still waits on the person.
    update(briefed.approval());
    expect(send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ event: 'session.approval' }));
    const typed = at('delegate', '這裡改用 A', T3, origin);
    update(typed.replying());
    update(typed.finished());
    await vi.advanceTimersByTimeAsync(FINISHED_PUSH_DELAY_MS);
    expect(finishedCalls(send)).toHaveLength(1);
  }));

  it('asks for every confirmation, the ones after the first in the same turn quietly', () => withNotifications(async (send) => {
    const first = at('asks', '幫我部署', T1);
    update(session({ id: 'asks', turnPhase: 'idle' }));
    update(first.replying());
    update(first.approval());
    update(first.replying());
    update(first.approval());
    const approvals = () => send.mock.calls.filter(([, n]) => (n as { event: string }).event === 'session.approval').map(([, n]) => !!(n as { quiet?: boolean }).quiet);
    expect(approvals()).toEqual([false, true]);
    const next = at('asks', '再部署一次', T3);
    update(next.replying());
    update(next.approval());
    expect(approvals()).toEqual([false, true, false]);
  }));
});

describe('notifications for a session in the trash', () => {
  it('never notifies for a write that lands after the session was deleted', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    vi.resetModules();
    const stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-notifications-trash-'));
    vi.stubEnv('HESTIA_STATE_DIR', stateDir);
    try {
      const registry = await import('../src/registry/index.js');
      const notifications = await import('../src/notifications/index.js');
      const send = vi.fn(async () => {});
      const stop = notifications.startNotifications(send);
      try {
        const created = await registry.createSession('/work/app', 'proj-1');
        await registry.updateSession(created.id, { status: 'ready', turnPhase: 'replying', provider: 'claude', runtimeId: 'claude-code' });
        await registry.trashSession(created.id);
        // A reply finishing in a late write, after the delete.
        await registry.updateSession(created.id, { status: 'ready', turnPhase: 'idle', turnEndedBy: 'transcript' });
        expect(send).not.toHaveBeenCalled();
      } finally {
        stop();
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
