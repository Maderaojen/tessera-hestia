import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationSegment, ManagedSession } from '../../src/records/types.js';

// A message sent before its CLI can take it:
// the host holds it and types it itself once the CLI is at its own input
// box — no app on screen, nothing but the poller's look. Only tmux and the
// record store are stood in for; the gate, the Claude Code driver's screen
// reading and the send are the real ones.

let pane = '';
// The CLI's input box, as read with its colours (sync/cancelledSend.ts); null: as `pane`.
let box: string | null = null;
vi.mock('../../src/multiplexer/index.js', () => ({
  readScreen: vi.fn(async (_target: string, opts?: { ansi?: boolean }) => (opts?.ansi && box !== null ? box : pane)),
  sessionPresence: vi.fn(async () => 'present'),
  submitText: vi.fn(async () => {}),
  submitPasted: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  sendEditKeys: vi.fn(async () => {}),
  typeText: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));
vi.mock('../../src/sync/submitCheck.js', () => ({ confirmSubmitted: vi.fn(async () => ({ kind: 'submitted', enters: 0 })) }));
vi.mock('../../src/runtimes/unknown-screens.js', () => ({ noteUnknownScreen: vi.fn() }));

// The record store, in memory.
const records = new Map<string, ManagedSession>();
vi.mock('../../src/registry/index.js', () => ({
  getSession: vi.fn(async (id: string) => records.get(id)),
  listSessions: vi.fn(async () => [...records.values()]),
  markTmuxGone: vi.fn(async () => []),
  updateSession: vi.fn(async (id: string, patch: Partial<ManagedSession>) => {
    const current = records.get(id);
    if (!current) return undefined;
    const next = { ...current, ...patch };
    records.set(id, next);
    return next;
  }),
  updateConversation: vi.fn(async (id: string, conversationId: string, patch: Partial<ConversationSegment>) => {
    const current = records.get(id);
    if (!current) return undefined;
    const conversations = current.conversations!.map((conversation) => (conversation.id === conversationId ? { ...conversation, ...patch } : conversation));
    const next = { ...current, ...patch, conversations } as ManagedSession;
    records.set(id, next);
    return next;
  }),
}));

const multiplexer = await import('../../src/multiplexer/index.js');
const { advanceQueuedSend, forceQueuedSend, queueSend, withdrawQueuedSend } = await import('../../src/services/queuedSend.js');
const { sessionFor } = await import('../../src/session-dto/index.js');

const capture = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', 'claude', name), 'utf8');
const TRUST = capture('workspace_trust+decline.2.1.335.txt');
const INPUT_BOX = capture('input_ready.2.1.300-update-installed.txt');
// No input box the host knows: the CLI's screen gone, a shell instead.
const UNKNOWN = capture('unknown.after-decline-sample.txt');
// Claude's input box empty, and with words someone typed in the terminal (fixtures/cancelled-send).
const boxCapture = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'cancelled-send', name), 'utf8');
const BOX_EMPTY = boxCapture('claude.late-esc.2.1.314.ansi.txt');
const BOX_TYPED = boxCapture('claude.early-esc.2.1.314.ansi.txt').replace('給我一段200字中文', '我在終端機打的字');

const conversation: ConversationSegment = {
  id: 'conversation-1', sequence: 1, kind: 'cli', provider: 'claude', runtimeId: 'claude-code', launchProfile: null, providerSessionId: 'abc',
  startedAt: '2026-12-15T00:00:00Z', endedAt: null, startReason: 'launch', endReason: null,
  transcript: { state: 'pending', file: null, identity: null }, lastUserMessageAt: null, lastUserMessageText: null,
  deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns: [],
} as ConversationSegment;

// A new session whose CLI is still starting (a create-and-launch).
function starting(): ManagedSession {
  return {
    id: 's1', tmuxName: 'hestia-s1', cwd: '/new/folder', projectId: 'p1', alias: null, createdAt: '2026-12-15T00:00:00Z',
    provider: null, providerSessionId: null, providerSessionFile: null, providerLaunchedAt: null,
    status: 'launching', lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, lastError: null,
    pendingInteraction: null, turns: [], turnsSourceFile: null, activeConversationId: null, conversations: [],
    launchPending: { provider: 'claude', runtimeId: 'claude-code', providerSessionId: 'abc', providerLaunchedAt: '2026-12-15T00:00:00Z', previousStatus: 'ready', launchProfile: {} as never },
  } as unknown as ManagedSession;
}

// Its CLI confirmed: bound, its conversation started, nothing sent yet.
function cliUp(): void {
  records.set('s1', {
    ...records.get('s1')!, status: 'ready', turnPhase: 'idle', provider: 'claude', providerSessionId: 'abc', launchPending: null,
    activeConversationId: 'conversation-1', conversations: [conversation],
  } as ManagedSession);
}

const typed = () => [...vi.mocked(multiplexer.submitText).mock.calls, ...vi.mocked(multiplexer.submitPasted).mock.calls];
const delivery = () => sessionFor({ query: {} } as never, records.get('s1')!).deliveryState ?? null;
const stage = () => delivery()?.state ?? null;

beforeEach(() => {
  records.clear();
  records.set('s1', starting());
  pane = '';
  box = null;
});
afterEach(() => {
  vi.clearAllMocks();
});

describe('a message sent before its CLI can take it', () => {
  it('is held while the CLI starts, then typed by the host once the CLI is at its input box', async () => {
    await queueSend('s1', '修登入頁', []);
    expect(typed()).toHaveLength(0);
    expect(stage()).toBe('starting');
    expect(sessionFor({ query: {} } as never, records.get('s1')!).queuedSend).toMatchObject({ text: '修登入頁' });

    cliUp();
    pane = INPUT_BOX;
    // The poller's look; no app involved.
    await advanceQueuedSend('s1');

    expect(typed()).toHaveLength(1);
    expect(JSON.stringify(typed()[0])).toContain('修登入頁');
    expect(records.get('s1')!.queuedSend).toBeNull();
    // From here on it is any send.
    expect(stage()).toBe('awaiting');
    expect(records.get('s1')!.conversations![0]!.lastUserMessageText).toBe('修登入頁');
  });

  it('waits through a trust question, nothing typed, and goes in once it is answered', async () => {
    await queueSend('s1', '看一下這個資料夾', []);
    cliUp();
    pane = TRUST;
    await advanceQueuedSend('s1');
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(0);
    expect(stage()).toBe('waiting_answer');

    pane = INPUT_BOX;
    records.set('s1', { ...records.get('s1')!, startupPrompt: null });
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(1);
    expect(stage()).toBe('awaiting');
  });

  it('is never typed twice: looks at once, a look after it went, the same words sent again', async () => {
    await queueSend('s1', '只送一次', []);
    cliUp();
    pane = INPUT_BOX;
    await Promise.all([advanceQueuedSend('s1'), advanceQueuedSend('s1'), advanceQueuedSend('s1')]);
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(1);

    // A retried request while it waited is the same message.
    records.set('s1', starting());
    await queueSend('s1', '再一次', []);
    await queueSend('s1', '再一次', []);
    expect(records.get('s1')!.queuedSend).toMatchObject({ text: '再一次' });
    expect(await queueSend('s1', '別的話', [])).toEqual({ ok: false, code: 'send_already_queued' });
  });

  it('a start that failed keeps it, with why; a new launch takes it back to starting', async () => {
    await queueSend('s1', '整理下載', []);
    records.set('s1', { ...records.get('s1')!, status: 'ready', launchPending: null, lastError: 'claude: command not found' });
    await advanceQueuedSend('s1');
    expect(sessionFor({ query: {} } as never, records.get('s1')!).deliveryState).toMatchObject({ state: 'start_failed', reason: 'claude: command not found' });
    expect(typed()).toHaveLength(0);

    // 重試: a new launch.
    records.set('s1', { ...records.get('s1')!, status: 'launching', launchPending: starting().launchPending, lastError: null });
    await advanceQueuedSend('s1');
    expect(stage()).toBe('starting');
    expect(records.get('s1')!.queuedSend?.text).toBe('整理下載');
  });

  it('a launch cancelled lets it go; 取消 takes it back with its words', async () => {
    await queueSend('s1', '取消我', []);
    expect(await withdrawQueuedSend('s1')).toMatchObject({ text: '取消我' });
    expect(records.get('s1')!.queuedSend).toBeNull();

    await queueSend('s1', '取消啟動', []);
    records.set('s1', { ...records.get('s1')!, status: 'ready', launchPending: null, lastError: null });
    await advanceQueuedSend('s1');
    expect(records.get('s1')!.queuedSend).toBeNull();
    expect(typed()).toHaveLength(0);
  });

  it('a typing that failed puts it back, and the next look types it once', async () => {
    await queueSend('s1', '再打一次', []);
    cliUp();
    pane = INPUT_BOX;
    vi.mocked(multiplexer.submitText).mockRejectedValueOnce(new Error('tmux gone'));
    vi.mocked(multiplexer.submitPasted).mockRejectedValueOnce(new Error('tmux gone'));
    await advanceQueuedSend('s1');
    expect(records.get('s1')!.queuedSend).toMatchObject({ text: '再打一次' });

    vi.mocked(multiplexer.submitText).mockClear();
    vi.mocked(multiplexer.submitPasted).mockClear();
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(1);
    expect(records.get('s1')!.queuedSend).toBeNull();
  });

  it('a screen it can\'t read for a moment, as every CLI just started has, says nothing; the input box, and it goes', async () => {
    await queueSend('s1', '剛啟動', []);
    cliUp();
    const at = Date.now();
    pane = '';
    await advanceQueuedSend('s1', new Date(at));
    pane = UNKNOWN;
    await advanceQueuedSend('s1', new Date(at + 1_500));
    expect(delivery()).toMatchObject({ state: 'starting' });
    pane = INPUT_BOX;
    await advanceQueuedSend('s1', new Date(at + 3_000));
    expect(typed()).toHaveLength(1);
  });

  it('at a screen the host can\'t read it waits, saying so; 仍要送出 has the host type it once', async () => {
    await queueSend('s1', '照樣送出', []);
    cliUp();
    pane = UNKNOWN;
    await advanceQueuedSend('s1');
    await advanceQueuedSend('s1', new Date(Date.now() + 5_000));
    expect(typed()).toHaveLength(0);
    expect(delivery()).toMatchObject({ state: 'waiting_answer', waiting: 'unknown_screen' });

    expect(await forceQueuedSend('s1')).toMatchObject({ ok: true });
    expect(typed()).toHaveLength(1);
    expect(JSON.stringify(typed()[0])).toContain('照樣送出');
    expect(records.get('s1')!.queuedSend).toBeNull();
    expect(stage()).toBe('awaiting');
    // Nothing waits any more: the poller's next look types nothing.
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(1);
  });

  it('仍要送出 with the poller looking at the same time is typed once, whichever looks first', async () => {
    for (const order of ['poller first', 'force first'] as const) {
      records.set('s1', starting());
      vi.mocked(multiplexer.submitText).mockClear();
      vi.mocked(multiplexer.submitPasted).mockClear();
      await queueSend('s1', order, []);
      cliUp();
      pane = UNKNOWN;
      await advanceQueuedSend('s1');
      const looks = order === 'poller first'
        ? [advanceQueuedSend('s1'), forceQueuedSend('s1'), advanceQueuedSend('s1')]
        : [forceQueuedSend('s1'), advanceQueuedSend('s1'), forceQueuedSend('s1')];
      await Promise.all(looks);
      await advanceQueuedSend('s1');
      expect(typed(), order).toHaveLength(1);
      expect(records.get('s1')!.queuedSend, order).toBeNull();
    }
  });

  it('仍要送出 passes only the unknown screen: a trust question still holds it', async () => {
    await queueSend('s1', '先等信任', []);
    cliUp();
    pane = TRUST;
    await advanceQueuedSend('s1');
    expect(await forceQueuedSend('s1')).toMatchObject({ ok: false, code: 'startup_prompt_pending' });
    expect(typed()).toHaveLength(0);
    expect(stage()).toBe('waiting_answer');
  });

  it('the CLI\'s input box holding other text: waits saying so, and goes in by itself once it is cleared', async () => {
    await queueSend('s1', '等輸入框清空', []);
    cliUp();
    pane = INPUT_BOX;
    box = BOX_TYPED;
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(0);
    expect(delivery()).toMatchObject({ state: 'waiting_answer', waiting: 'input_box_text' });

    box = BOX_EMPTY;
    await advanceQueuedSend('s1');
    expect(typed()).toHaveLength(1);
    expect(JSON.stringify(typed()[0])).toContain('等輸入框清空');
    expect(stage()).toBe('awaiting');
  });
});
