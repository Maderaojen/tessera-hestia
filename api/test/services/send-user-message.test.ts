import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunningSession } from '../../src/services/messages.js';

// sendUserMessage after typing: a pasted send has its box checked (and its
// lost Enter pressed again, sync/submitCheck.ts); a typed one doesn't.
const submitPasted = vi.fn(async (..._args: unknown[]) => {});
const submitText = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../../src/multiplexer/index.js', () => ({
  submitPasted: (...args: unknown[]) => submitPasted(...args),
  submitText: (...args: unknown[]) => submitText(...args),
}));
const confirmSubmitted = vi.fn(async (..._args: unknown[]) => ({ kind: 'submitted', enters: 0 }));
vi.mock('../../src/sync/submitCheck.js', () => ({ confirmSubmitted: (...args: unknown[]) => confirmSubmitted(...args) }));
const events: { action: string; result: string; detail?: Record<string, unknown> }[] = [];
vi.mock('../../src/records/session-events.js', () => ({
  recordSessionEvent: async (event: (typeof events)[number]) => { events.push(event); },
}));
vi.mock('../../src/sync/turnEffects.js', () => ({ applyTurnEffects: async (session: unknown) => session }));

const { sendUserMessage } = await import('../../src/services/messages.js');
const { claudeCodeRuntime } = await import('../../src/runtimes/claude-code.js');

const session = { id: 's1', tmuxName: 'hestia-dev-s1', activeConversationId: 'c1', turnPhase: 'idle', conversations: [] } as unknown as RunningSession;
const WITH_UPLOAD = '這個區塊有時候會消失？\n\n/Users/jen-mbpr/.config/madera/hestia-dev/uploads/b5f45274/c58d6c40.png';

beforeEach(() => { submitPasted.mockClear(); submitText.mockClear(); confirmSubmitted.mockClear(); events.length = 0; });

describe('sendUserMessage', () => {
  it('returns without waiting on the box, which is watched in the background', async () => {
    let finish!: () => void;
    confirmSubmitted.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ kind: 'submitted', enters: 0 }); }));
    await sendUserMessage(session, claudeCodeRuntime, WITH_UPLOAD);
    expect(confirmSubmitted).toHaveBeenCalledOnce();
    finish();
  });

  it('checks the box after a pasted send', async () => {
    await sendUserMessage(session, claudeCodeRuntime, WITH_UPLOAD);
    expect(submitPasted).toHaveBeenCalledOnce();
    expect(confirmSubmitted).toHaveBeenCalledWith('hestia-dev-s1', claudeCodeRuntime, WITH_UPLOAD);
    expect(events).toEqual([]);
  });

  it('records when it took Enter again, or when the text stayed in the box', async () => {
    confirmSubmitted.mockResolvedValueOnce({ kind: 'submitted', enters: 1 });
    await sendUserMessage(session, claudeCodeRuntime, WITH_UPLOAD);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    confirmSubmitted.mockResolvedValueOnce({ kind: 'held', enters: 2 });
    await sendUserMessage(session, claudeCodeRuntime, WITH_UPLOAD);
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events.map(({ action, result, detail }) => [action, result, detail?.enters])).toEqual([
      ['send_enter_repeated', 'ok', 1],
      ['send_enter_repeated', 'failed', 2],
    ]);
  });

  it('leaves a short typed send as it was', async () => {
    await sendUserMessage(session, claudeCodeRuntime, '好');
    expect(submitText).toHaveBeenCalledOnce();
    expect(confirmSubmitted).not.toHaveBeenCalled();
  });
});
