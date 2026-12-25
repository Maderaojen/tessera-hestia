// 測試：模組聽到一輪結束——CLI 自己被叫醒的那一輪結束時也算
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenTurn } from '../../src/providers/types.js';
import type { ModuleTurnEnded } from '../../src/module-host/types.js';
import type { ManagedSession } from '../../src/records/types.js';

vi.mock('../../src/sync/binding.js', async (original) => ({ ...await original<typeof import('../../src/sync/binding.js')>(), resolvedBinding: vi.fn() }));

const { resolvedBinding } = await import('../../src/sync/binding.js');
const sessionStream = await import('../../src/streams/session-stream.js');
const { createModuleSessions } = await import('../../src/module-host/sessions.js');

// What the transcript ends on, as the adapter says (null: no turn going).
let open: OpenTurn | null = null;

const session = (patch: Partial<ManagedSession> = {}) => ({
  id: 's1', status: 'ready', turnPhase: 'idle', turnEndedBy: 'transcript', activeConversationId: 'c1',
  conversations: [{
    id: 'c1', sequence: 1, provider: 'claude', providerSessionId: 'p-1', startReason: 'launch',
    turns: [{ index: 0, user: { text: 'go', at: '2026-11-08T12:05:36Z' }, assistant: { text: 'done', at: '2026-11-08T12:07:03Z' } }],
  }],
  ...patch,
}) as unknown as ManagedSession;

const update = (patch: Partial<ManagedSession>) => sessionStream.publish('s1', { type: 'update', session: session(patch) });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

let heard: ModuleTurnEnded[];
let off: () => void;

beforeEach(() => {
  open = null;
  vi.mocked(resolvedBinding).mockReturnValue({ file: '/t.jsonl', adapter: { openTurnAtEnd: async () => open } } as never);
  heard = [];
  off = createModuleSessions().onTurnEnded((ended) => heard.push(ended));
});
afterEach(() => off());

const LAST_TURN = { sessionId: 's1', conversationId: 'c1', turnIndex: 0, provider: 'claude', providerSessionId: 'p-1', launchedByApp: true };

describe('a turn that ended, as a module hears it (ModuleHost version 3)', () => {
  it('is the reply the app waited on, once the transcript ends it', async () => {
    update({ turnPhase: 'replying' });
    update({});
    await settled();
    expect(heard).toEqual([LAST_TURN]);
  });

  // 2026-11-08, Claude Code 2.1.318: a subagent's hand-back (or a background
  // task's notification) wakes the CLI without a prompt; the session stays
  // idle throughout (only backgroundTurn says so), and that stop's reply,
  // with its done, was never read.
  it('is also the turn the CLI opened by itself, once the transcript closes it: the last turn again', async () => {
    update({});
    update({ backgroundTurn: true });
    update({ backgroundTurn: false });
    await settled();
    expect(heard).toEqual([LAST_TURN]);
  });

  it('is not that turn going quiet with no end written (the light out after a while), nor a send taking it over', async () => {
    update({});
    update({ backgroundTurn: true });
    open = { openedBy: 'cli', at: null };
    update({ backgroundTurn: false });
    await settled();
    open = null;
    update({ backgroundTurn: true });
    update({ backgroundTurn: false, turnPhase: 'replying' });
    await settled();
    expect(heard).toEqual([]);
  });

  it('is nothing on the first update it sees, nor while the CLI\'s turn goes on', async () => {
    update({ backgroundTurn: false });
    update({ backgroundTurn: true });
    update({ backgroundTurn: true });
    await settled();
    expect(heard).toEqual([]);
  });
});
