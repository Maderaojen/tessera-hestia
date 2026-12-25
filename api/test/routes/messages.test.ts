import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withCliInput } from '../../src/sync/sessionLock.js';
import type { ManagedSession } from '../../src/records/types.js';
import { readClaudeInteraction } from '../../src/providers/claude-interaction.js';
import { interactionId } from '../../src/sync/interaction.js';
import { useRunAsSource } from '../support/account-sources.js';
import { withoutVerifiedInterrupt } from '../support/unverified-interrupt.js';
import { addSendTaker, type OutgoingSendOffer } from '../../src/sync/sendTakers.js';

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  submitText: vi.fn(async () => {}),
  submitPasted: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  sendEditKeys: vi.fn(async () => {}),
  typeText: vi.fn(async () => {}),
  runCommandLine: vi.fn(async () => {}),
  readScreen: vi.fn(async () => ''),
  screenSize: vi.fn(async () => null),
  sessionPresence: vi.fn(async () => 'present'),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'C-c'],
}));

// The box watch after a pasted send runs in the background for seconds
// (its own tests: test/sync/submitCheck.test.ts); left running it would read
// the panes queued for the next test.
vi.mock('../../src/sync/submitCheck.js', () => ({ confirmSubmitted: vi.fn(async () => ({ kind: 'submitted', enters: 0 })) }));

vi.mock('../../src/sync/pendingInteraction.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../src/sync/pendingInteraction.js')>()), refreshPendingInteraction: vi.fn(async () => {}) }));
vi.mock('../../src/sync/tracker.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../src/sync/tracker.js')>()), noteControlKey: vi.fn() }));

vi.mock('../../src/sync/stopImport.js', () => ({ importTurnsAfterStop: vi.fn(async () => {}) }));

vi.mock('../../src/registry/index.js', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(),
  markTmuxGone: vi.fn(async () => []),
  updateSession: vi.fn(),
  updateConversation: vi.fn(),
  beginPendingClear: vi.fn(),
  notePendingClearDelivery: vi.fn(async () => undefined),
  releaseClearAttempt: vi.fn(),
  removeSession: vi.fn(),
  reconcile: vi.fn(async () => {}),
}));

const registry = await import('../../src/registry/index.js');
const multiplexer = await import('../../src/multiplexer/index.js');
const { refreshPendingInteraction } = await import('../../src/sync/pendingInteraction.js');
const { noteControlKey } = await import('../../src/sync/tracker.js');
const { importTurnsAfterStop } = await import('../../src/sync/stopImport.js');

function makeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 'sess-1',
    tmuxName: 'hestia-sess-1',
    cwd: '/some/project',
    projectId: 'proj-1',
    alias: null,
    createdAt: '2026-01-01T00:00:00Z',
    provider: 'claude',
    providerSessionId: 'abc',
    providerSessionFile: null,
    providerLaunchedAt: '2026-01-01T00:00:00Z',
    status: 'ready',
    lastUserMessageAt: null,
    lastUserMessageText: null,
    deliveryUnconfirmedText: null,
    lastError: null,
    pendingInteraction: null,
    turns: [],
    turnsSourceFile: null,
    activeConversationId: 'conversation-1',
    conversations: [{
      id: 'conversation-1', sequence: 1, kind: 'cli', provider: 'claude', runtimeId: 'claude-code', launchProfile: null, providerSessionId: 'abc',
      startedAt: '2026-01-01T00:00:00Z', endedAt: null, startReason: 'launch', endReason: null,
      // Something was sent already: the first message's own check
      // (launch_screen_unknown) is tested on its own below.
      transcript: { state: 'pending', file: null, identity: null }, lastUserMessageAt: '2026-01-01T00:00:01Z', lastUserMessageText: null,
      deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns: [],
    }],
    ...overrides,
  };
}

let auth: string;

// The recorded launches here name the 'janus' source.
useRunAsSource('janus');

beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
});

afterEach(() => {
  // Reset, not just clear: an unconsumed mockResolvedValueOnce must never
  // leak into the next test (vitest 3 restores each vi.fn's own default).
  vi.resetAllMocks();
});

describe('POST /api/sessions/:id/messages', () => {
  it('400s on empty text', async () => {
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '' });
    expect(res.status).toBe(400);
  });

  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/nope/messages')
      .set('Authorization', auth)
      .send({ text: 'hi' });
    expect(res.status).toBe(404);
  });

  it('409s when the session is dead', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/messages')
      .set('Authorization', auth)
      .send({ text: 'hi' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/dead/);
    expect(res.body.code).toBe('session_dead');
  });

  it('409s, typing nothing, when the tmux is gone though the record still says ready', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession({ status: 'ready' }));
    vi.mocked(registry.listSessions).mockResolvedValue([]);
    vi.mocked(multiplexer.sessionPresence).mockResolvedValue('gone');
    for (const text of ['hi', '/clear']) {
      const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('session_dead');
    }
    const cleared = await request(createApp()).post('/api/sessions/sess-1/clear').set('Authorization', auth).send();
    expect(cleared.body.code).toBe('session_dead');
    // Reconciled the way GET /sessions would have.
    expect(registry.markTmuxGone).toHaveBeenCalled();
    expect(multiplexer.submitPasted).not.toHaveBeenCalled();
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  // Sending is deliberately not gated on status === 'ready' — a session
  // stuck in 'waiting' (e.g. a slash command that never produces a real
  // transcript entry — see conversation notes) would otherwise become
  // permanently unable to accept new input, which is worse than the risk
  // of a send landing while the CLI isn't actually listening.
  it('still sends text even when the session is already waiting', async () => {
    const session = makeSession({ status: 'ready', turnPhase: 'replying' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', turnPhase: 'replying' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/messages')
      .set('Authorization', auth)
      .send({ text: 'hi' });
    expect(res.status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, 'hi');
  });

  // Claude Code 2.1.314 put a send cancelled by an early Esc back into its
  // box (fixtures/cancelled-send); what is typed next would join it.
  describe("the CLI's input box before typing", () => {
    const FIXTURES = path.join(import.meta.dirname, '../fixtures/cancelled-send');
    const HOLDS_CANCELLED = readFileSync(path.join(FIXTURES, 'claude.early-esc.2.1.314.ansi.txt'), 'utf-8');
    const EMPTY = readFileSync(path.join(FIXTURES, 'claude.late-esc.2.1.314.ansi.txt'), 'utf-8');
    const OTHER = HOLDS_CANCELLED.replace('給我一段200字中文', '我在終端機打的字');
    const cancelledText = '給我一段200字中文';
    const SENT_AT = '2026-10-30T08:31:33.700Z';
    // The real transcript up to the moment after the Esc (only the user
    // record), and up to a reply having come.
    const RECORDS = readFileSync(path.join(FIXTURES, 'claude.early-and-late-esc.2.1.314.jsonl'), 'utf-8').trim().split('\n');
    const transcriptDir = mkdtempSync(path.join(os.tmpdir(), 'hestia-cancelled-'));
    const UNANSWERED = path.join(transcriptDir, 'unanswered.jsonl');
    writeFileSync(UNANSWERED, `${RECORDS.filter((line) => (JSON.parse(line) as { timestamp: string }).timestamp < '2026-10-30T08:33:00Z').join('\n')}\n`);
    const ANSWERED = path.join(transcriptDir, 'answered.jsonl');
    writeFileSync(ANSWERED, `${RECORDS.join('\n')}\n`);

    function sentAndCancelled(file = UNANSWERED): ManagedSession {
      const base = makeSession({ status: 'ready', turnPhase: 'replying', lastUserMessageText: cancelledText, lastUserMessageAt: SENT_AT });
      return {
        ...base,
        conversations: [{
          ...base.conversations![0]!, lastUserMessageText: cancelledText, lastUserMessageAt: SENT_AT,
          transcript: { state: 'resolved', file, identity: 'pinned_id' },
        }],
      };
    }

    // The box as captured with attributes; a plain capture reads the same rows.
    function boxShows(...screens: string[]): void {
      let shown = 0;
      vi.mocked(multiplexer.readScreen).mockImplementation(async (_target, opts) => {
        const screen = screens[Math.min(shown, screens.length - 1)]!;
        if (opts?.ansi) shown += 1;
        return screen;
      });
    }

    it('empties a send the CLI took back out of the box, offers it back, then types the new message alone', async () => {
      const session = sentAndCancelled();
      vi.mocked(registry.getSession).mockResolvedValue(session);
      vi.mocked(registry.updateConversation).mockResolvedValue(session);
      // Read before clearing, after clearing, and once more before typing.
      boxShows(HOLDS_CANCELLED, EMPTY);

      const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hello there' });

      expect(res.status).toBe(202);
      expect(multiplexer.sendEditKeys).toHaveBeenCalledWith(session.tmuxName, expect.arrayContaining(['C-u', 'BSpace']));
      expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, 'hello there');
      // The cancelled send ends its turn and is kept, before the new one is recorded.
      const [cancel, sent] = vi.mocked(registry.updateConversation).mock.calls;
      expect(cancel![2].unconfirmedSends).toEqual([{ text: cancelledText, at: SENT_AT, flagged: true, cancelled: true }]);
      expect(cancel![2].deliveryState).toEqual({ state: 'cancelled', since: expect.any(String), sentAt: SENT_AT });
      expect(cancel![3]).toMatchObject({ turnPhase: 'idle', turnEndedBy: 'cancelled' });
      expect(sent![2]).toMatchObject({ lastUserMessageText: 'hello there' });
    });

    it('types nothing into a box holding something else, and says why', async () => {
      const session = sentAndCancelled();
      vi.mocked(registry.getSession).mockResolvedValue(session);
      boxShows(OTHER);

      const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hello there' });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('input_box_has_text');
      expect(multiplexer.submitText).not.toHaveBeenCalled();
      expect(multiplexer.sendEditKeys).not.toHaveBeenCalled();
      expect(registry.updateConversation).not.toHaveBeenCalled();
    });

    it('leaves the same words alone once the transcript has a reply to that send: typed again by someone', async () => {
      const session = sentAndCancelled(ANSWERED);
      vi.mocked(registry.getSession).mockResolvedValue(session);
      boxShows(HOLDS_CANCELLED);

      const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hello there' });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('input_box_has_text');
      expect(multiplexer.sendEditKeys).not.toHaveBeenCalled();
      expect(registry.updateConversation).not.toHaveBeenCalled();
    });

    it('types nothing when the box would not empty', async () => {
      const session = sentAndCancelled();
      vi.mocked(registry.getSession).mockResolvedValue(session);
      vi.mocked(registry.updateConversation).mockResolvedValue(session);
      boxShows(HOLDS_CANCELLED);

      const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hello there' });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('input_box_has_text');
      expect(multiplexer.submitText).not.toHaveBeenCalled();
    });
  });

  it("pastes into a Codex pane with the Codex driver's submit delay", async () => {
    const base = makeSession();
    const session = makeSession({
      provider: 'codex', runtimeId: 'codex-cli',
      conversations: [{ ...base.conversations![0]!, provider: 'codex', runtimeId: 'codex-cli' }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(session);
    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hi' });
    expect(res.status).toBe(202);
    expect(multiplexer.submitPasted).toHaveBeenCalledWith(session.tmuxName, 'hi', 100);
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('sends text, sets status to waiting, records lastUserMessageText, returns 202', async () => {
    const session = makeSession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', turnPhase: 'replying' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/messages')
      .set('Authorization', auth)
      .send({ text: 'hello there' });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('waiting');
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, 'hello there');
    expect(registry.updateConversation).toHaveBeenCalledWith(session.id, 'conversation-1', expect.objectContaining({
      lastUserMessageText: 'hello there',
      deliveryUnconfirmedText: null,
    }), { turnPhase: 'replying', turnEndedBy: null });
  });

  it('keeps tracking an earlier unconfirmed send when a new message is sent', async () => {
    const earlier = { text: '第一個問題', at: '2026-09-25T10:00:00.000Z', flagged: false };
    const session = makeSession({
      conversations: [{ ...makeSession().conversations![0]!, unconfirmedSends: [earlier] }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', turnPhase: 'replying' }));

    await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'Hi' });

    const patch = vi.mocked(registry.updateConversation).mock.calls[0]![2];
    expect(patch.unconfirmedSends).toEqual([earlier, { text: 'Hi', at: expect.any(String), flagged: false }]);
  });

  it('says a send is awaiting the CLI from when it was sent, and a slash command nothing', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', turnPhase: 'replying' }));
    await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'Hi' });
    const patch = vi.mocked(registry.updateConversation).mock.calls[0]![2];
    expect(patch.deliveryState).toEqual({ state: 'awaiting', since: patch.lastUserMessageAt, sentAt: patch.lastUserMessageAt });

    vi.mocked(registry.updateConversation).mockClear();
    const awaiting = { state: 'awaiting' as const, since: '2026-09-25T10:00:00.000Z', sentAt: '2026-09-25T10:00:00.000Z' };
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ conversations: [{ ...makeSession().conversations![0]!, deliveryState: awaiting }] }));
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', turnPhase: 'replying' }));
    await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/status' });
    expect(vi.mocked(registry.updateConversation).mock.calls[0]![2].deliveryState).toBeNull();
  });

  it('remembers which parts of a send were pasted, adding to the ones before', async () => {
    const earlier = { head: 'older paste', length: 11, hash: 'abc' };
    const session = makeSession({
      conversations: [{ ...makeSession().conversations![0]!, pastedTexts: [earlier] }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', turnPhase: 'replying' }));
    const text = '看這段\n\npasted block of text';

    await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth)
      .send({ text, pastes: [{ start: 5, end: text.length }] });

    const patch = vi.mocked(registry.updateConversation).mock.calls[0]![2];
    expect(patch.pastedTexts).toEqual([earlier, { head: 'pasted block of text', length: 20, hash: expect.any(String) }]);
  });

  it('400s on pastes that are not ranges', async () => {
    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth)
      .send({ text: 'hi', pastes: [{ start: -1, end: 'x' }] });
    expect(res.status).toBe(400);
  });

  it('turns Claude /clear into one exit request and immediately reports restarting', async () => {
    const profile = {
      id: 'native:claude', provider: 'claude' as const, source: 'native' as const,
      home: '/home/test/.claude', conversationRoot: '/home/test/.claude/projects',
      args: ['--dangerously-skip-permissions'],
      delegate: { kind: 'native' as const, executable: 'claude' },
    };
    const session = makeSession({
      launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.beginPendingClear).mockImplementationOnce(async (_id, attempt) => makeSession({
      ...session,
      status: 'launching',
      clearPending: attempt,
    }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/messages')
      .set('Authorization', auth)
      .send({ text: ' /clear ' });

    expect(res.status).toBe(202);
    expect(res.body.status).toBe('launching');
    expect(res.body.claudeClearPending).toBe(true);
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '/exit');
    expect(registry.beginPendingClear).toHaveBeenCalledWith(
      session.id,
      expect.objectContaining({ conversationId: 'conversation-1', phase: 'waiting_exit', newProviderSessionId: expect.any(String) }),
    );
    expect(vi.mocked(registry.beginPendingClear).mock.calls[0]?.[1].launchArgv).toEqual([
      'env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', 'claude', '--dangerously-skip-permissions', '--session-id', expect.any(String),
    ]);
    expect(multiplexer.submitText).not.toHaveBeenCalledWith(session.tmuxName, '/clear');
  });

  it('uses the saved Janus profile when restarting Claude after /clear', async () => {
    const profile = {
      id: 'janus:work', provider: 'claude' as const, source: 'janus' as const, profileName: 'work',
      home: '/janus/work', conversationRoot: '/janus/work/projects',
      delegate: { kind: 'janus' as const, executable: '/usr/local/bin/janus' },
    };
    const session = makeSession({
      launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.beginPendingClear).mockImplementationOnce(async (_id, attempt) => makeSession({
      ...session, status: 'launching', clearPending: attempt,
    }));
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/clear' });

    expect(res.status).toBe(202);
    expect(vi.mocked(registry.beginPendingClear).mock.calls[0]?.[1].launchArgv).toEqual([
      'env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', '/usr/local/bin/janus', 'run', 'work', '--session-id', expect.any(String),
    ]);
  });

  it.each([
    { provider: 'codex' as const, runtimeId: 'codex-cli' as const, executable: 'codex', exit: 'control' as const },
    { provider: 'gemini' as const, runtimeId: 'agy' as const, executable: 'agy', exit: 'text' as const },
  ])('starts a fresh $runtimeId after its validated exit plan', async ({ provider, runtimeId, executable, exit }) => {
    const profile = {
      id: `native:${executable}`, provider, runtimeId, source: 'native' as const,
      home: `/private/${executable}`, conversationRoot: `/private/${executable}/conversations`,
      delegate: { kind: 'native' as const, executable },
    };
    const session = makeSession({
      provider, runtimeId, providerSessionId: null, launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, provider, runtimeId, providerSessionId: null, launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.beginPendingClear).mockImplementationOnce(async (_id, attempt) => makeSession({
      ...session, status: 'launching', clearPending: attempt,
    }));

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/clear' });

    expect(res.status).toBe(202);
    expect(registry.beginPendingClear).toHaveBeenCalledWith(session.id, expect.objectContaining({
      runtimeId, provider, phase: 'waiting_exit', delivery: 'exit_uncertain', newProviderSessionId: null,
      launchArgv: runtimeId === 'codex-cli' ? ['env', 'HEAVY_RUN_SESSION=codex-cli:sess-1', 'CODEX_HOME=/private/codex', 'codex', '-c', 'check_for_update_on_startup=false', '--no-daemon'] : ['env', 'AGY_CLI_DISABLE_AUTO_UPDATE=true', 'HEAVY_RUN_SESSION=agy:sess-1', 'agy'],
    }));
    if (exit === 'control') expect(multiplexer.sendKey).toHaveBeenCalledWith(session.tmuxName, 'C-c');
    else expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '/exit');
    expect(registry.notePendingClearDelivery).toHaveBeenCalledWith(session.id, expect.any(String), 'confirmed');
  });

  it('interrupts a replying Codex before its exit key, since C-c mid-turn only interrupts', async () => {
    const profile = {
      id: 'native:codex', provider: 'codex' as const, runtimeId: 'codex-cli' as const, source: 'native' as const,
      home: '/private/codex', conversationRoot: '/private/codex/sessions', delegate: { kind: 'native' as const, executable: 'codex' },
    };
    const session = makeSession({
      provider: 'codex', runtimeId: 'codex-cli', providerSessionId: null, launchProfile: profile, turnPhase: 'replying',
      conversations: [{ ...makeSession().conversations![0]!, provider: 'codex', runtimeId: 'codex-cli', providerSessionId: null, launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.beginPendingClear).mockImplementationOnce(async (_id, attempt) => makeSession({ ...session, status: 'launching', clearPending: attempt }));

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/clear' });

    expect(res.status).toBe(202);
    expect(vi.mocked(multiplexer.sendKey).mock.calls).toEqual([[session.tmuxName, 'Escape'], [session.tmuxName, 'C-c']]);
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('refuses /clear mid-reply for a runtime without a verified interrupt, sending nothing', async () => {
    onTestFinished(withoutVerifiedInterrupt());
    const profile = {
      id: 'native:agy', provider: 'gemini' as const, runtimeId: 'agy' as const, source: 'native' as const,
      home: '/private/agy', conversationRoot: '/private/agy/conversations', delegate: { kind: 'native' as const, executable: 'agy' },
    };
    const session = makeSession({
      provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: profile, turnPhase: 'replying',
      conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/clear' });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('請先停止回覆');
    expect(registry.beginPendingClear).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('retains the clear reservation if exit delivery is uncertain', async () => {
    const profile = {
      id: 'native:agy', provider: 'gemini' as const, runtimeId: 'agy' as const, source: 'native' as const,
      home: '/private/agy', conversationRoot: '/private/agy/conversations',
      delegate: { kind: 'native' as const, executable: 'agy' },
    };
    const session = makeSession({
      provider: 'gemini', runtimeId: 'agy', launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'agy', launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.beginPendingClear).mockImplementationOnce(async (_id, attempt) => makeSession({
      ...session, clearPending: attempt,
    }));
    vi.mocked(multiplexer.submitText).mockRejectedValueOnce(new Error('tmux delivery unknown'));

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/clear' });

    expect(res.status).toBe(503);
    expect(registry.notePendingClearDelivery).toHaveBeenCalledWith(session.id, expect.any(String), 'exit_uncertain', expect.any(String));
    expect(registry.releaseClearAttempt).toHaveBeenCalled();
  });

  it('fails closed for a provider whose exit capability is not validated', async () => {
    const session = makeSession({ provider: 'codex' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '/clear' });

    expect(res.status).toBe(409);
    expect(multiplexer.submitText).not.toHaveBeenCalledWith(session.tmuxName, '/clear');
    expect(registry.beginPendingClear).not.toHaveBeenCalled();
  });
});

describe('GET /api/sessions/:id/messages', () => {
  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).get('/api/sessions/nope/messages').set('Authorization', auth);
    expect(res.status).toBe(404);
  });

  it('returns the status/turns/lastError/pendingInteraction shape', async () => {
    const session = makeSession({
      turns: [{ index: 0, user: { text: 'hi', at: 't1' }, assistant: { text: 'hello', at: 't2' } }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1/messages').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: session.status,
      turns: [{ ...session.turns[0], user: { ...session.turns[0]!.user, attachments: [] } }],
      lastError: session.lastError,
      pendingInteraction: session.pendingInteraction,
    });
  });
});

describe('POST /api/sessions/:id/respond', () => {
  it('400s on an invalid body (neither key nor text)', async () => {
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/respond').set('Authorization', auth).send({});
    expect(res.status).toBe(400);
  });

  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/nope/respond')
      .set('Authorization', auth)
      .send({ key: 'Enter' });
    expect(res.status).toBe(404);
  });

  it('409s when there is no running CLI (no provider)', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ provider: null }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/respond')
      .set('Authorization', auth)
      .send({ key: 'Enter' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'no_running_cli', params: { status: expect.any(String) } });
  });

  it('409s when the session is dead', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/respond')
      .set('Authorization', auth)
      .send({ key: 'Enter' });
    expect(res.status).toBe(409);
  });

  it('sends a control key and returns 202', async () => {
    const session = makeSession({ status: 'ready', turnPhase: 'awaiting_approval' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/respond')
      .set('Authorization', auth)
      .send({ key: 'Escape' });
    expect(res.status).toBe(202);
    expect(multiplexer.sendKey).toHaveBeenCalledWith(session.tmuxName, 'Escape');
    // A keypress restarts the stuck-hint clock without pretending a message was sent.
    expect(noteControlKey).toHaveBeenCalledWith('sess-1');
    expect(registry.updateConversation).not.toHaveBeenCalled();
  });

  it('sends free text and returns 202', async () => {
    const session = makeSession({ status: 'ready', turnPhase: 'awaiting_approval' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/respond')
      .set('Authorization', auth)
      .send({ text: 'yes' });
    expect(res.status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, 'yes');
  });

  it('types text without its Enter when asked to (submit: false), as one line', async () => {
    const session = makeSession({ status: 'ready', turnPhase: 'awaiting_approval' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/respond')
      .set('Authorization', auth)
      .send({ text: 'name it\nq.txt', submit: false });
    expect(res.status).toBe(202);
    expect(multiplexer.typeText).toHaveBeenCalledWith(session.tmuxName, 'name it q.txt');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('rejects a key outside the known CONTROL_KEYS set', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/respond')
      .set('Authorization', auth)
      .send({ key: 'NotARealKey' });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/sessions/:id/resume', () => {
  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).post('/api/sessions/nope/resume').set('Authorization', auth);
    expect(res.status).toBe(404);
  });

  it("answers the session as it is when it isn't waiting/needs_interaction: free already (ADR 0123)", async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'ready' }));
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/resume').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 'sess-1', status: 'ready' });
    expect(registry.updateConversation).not.toHaveBeenCalled();
  });

  it('resumes a needs_interaction session back to ready, clearing pendingInteraction/lastError', async () => {
    const session = makeSession({
      status: 'ready',
      turnPhase: 'awaiting_approval',
      pendingInteraction: { kind: 'tool_permission', toolUseId: 't1', toolName: 'Write', input: {}, detectedAt: 'x' },
      lastError: 'stuck',
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(
      makeSession({ status: 'ready', turnPhase: 'idle', pendingInteraction: null, lastError: null }),
    );
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/resume').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.pendingInteraction).toBeNull();
    expect(res.body.lastError).toBeNull();
  });
});

describe('POST /api/sessions/:id/stop', () => {
  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).post('/api/sessions/nope/stop').set('Authorization', auth);
    expect(res.status).toBe(404);
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('answers the session as it is, sending nothing, when its CLI isn\'t running: stopped already (ADR 0123)', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/stop').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 'sess-1', status: 'dead' });
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('sends Esc into tmux and unlocks a waiting session straight to ready', async () => {
    const session = makeSession({ status: 'ready', turnPhase: 'replying', lastError: 'stuck' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ status: 'ready', lastError: null }));
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/stop').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(multiplexer.sendKey).toHaveBeenCalledWith(session.tmuxName, 'Escape');
    expect(registry.updateConversation).toHaveBeenCalledWith('sess-1', 'conversation-1', { pendingInteraction: null }, {
      turnPhase: 'idle',
      turnEndedBy: 'stop',
      pendingInteraction: null,
      lastError: null,
      stuckSince: null,
    });
    expect(res.body.status).toBe('ready');
    expect(importTurnsAfterStop).toHaveBeenCalledWith('sess-1');
  });

  it('still sends Esc but leaves state alone when the session is already ready', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'ready' }));
    const app = createApp();
    const res = await request(app).post('/api/sessions/sess-1/stop').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(multiplexer.sendKey).toHaveBeenCalledWith('hestia-sess-1', 'Escape');
    expect(registry.updateConversation).not.toHaveBeenCalled();
  });
});

describe('POST /api/sessions/:id/undelivered/dismiss', () => {
  const lost = { text: '第一個問題', at: '2026-09-25T10:00:00.000Z', flagged: true };
  const later = { text: 'Hi', at: '2026-09-25T10:00:30.000Z', flagged: true };

  it('drops only the named send and keeps the pending bubble flag in step', async () => {
    const session = makeSession({
      lastUserMessageText: 'Hi',
      conversations: [{ ...makeSession().conversations![0]!, lastUserMessageText: 'Hi', unconfirmedSends: [lost, later] }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(session);

    const res = await request(createApp()).post('/api/sessions/sess-1/undelivered/dismiss').set('Authorization', auth).send({ sentAt: lost.at });

    expect(res.status).toBe(200);
    expect(registry.updateConversation).toHaveBeenCalledWith('sess-1', 'conversation-1', { unconfirmedSends: [later], deliveryUnconfirmedText: 'Hi' });
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('is a no-op for a send that is no longer tracked', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());

    const res = await request(createApp()).post('/api/sessions/sess-1/undelivered/dismiss').set('Authorization', auth).send({ sentAt: lost.at });

    expect(res.status).toBe(200);
    expect(registry.updateConversation).not.toHaveBeenCalled();
  });

  it('400s without sentAt and 404s without an active conversation', async () => {
    expect((await request(createApp()).post('/api/sessions/sess-1/undelivered/dismiss').set('Authorization', auth).send({})).status).toBe(400);
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ activeConversationId: null }));
    expect((await request(createApp()).post('/api/sessions/sess-1/undelivered/dismiss').set('Authorization', auth).send({ sentAt: lost.at })).status).toBe(404);
  });
});

vi.mock('../../src/runtimes/unknown-screens.js', () => ({ noteUnknownScreen: vi.fn() }));

// ADR 0046 決策 5: the first message of a just-started conversation goes
// only into the CLI's own input box, unless the user sends it anyway.
describe('the first message of a just-started conversation', () => {
  const capture = (runtime: string, name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', runtime, name), 'utf8');
  const fresh = () => {
    const session = makeSession();
    return { ...session, conversations: [{ ...session.conversations![0]!, lastUserMessageAt: null }] } as ManagedSession;
  };
  const send = (body: object) => request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send(body);

  it('is held back, draft kept, while the pane shows no input box the app knows', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(fresh());
    // Read for a start-up screen, a permission prompt, then the input box.
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce(capture('claude', 'unknown.after-decline-sample.txt')).mockResolvedValueOnce(capture('claude', 'unknown.after-decline-sample.txt')).mockResolvedValueOnce(capture('claude', 'unknown.after-decline-sample.txt'));
    const res = await send({ text: '第一個問題' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('launch_screen_unknown');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('goes in at the input box, or when the user sends it anyway', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(fresh());
    // Read for a start-up screen, a permission prompt, then the input box.
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce(capture('claude', 'input_ready.2.1.300-update-installed.txt')).mockResolvedValueOnce(capture('claude', 'input_ready.2.1.300-update-installed.txt')).mockResolvedValueOnce(capture('claude', 'input_ready.2.1.300-update-installed.txt'));
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ turnPhase: 'replying' }));
    expect((await send({ text: 'Hi' })).status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledTimes(1);

    vi.mocked(registry.getSession).mockResolvedValueOnce(fresh());
    // Read for a start-up screen, a permission prompt, then the input box.
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce(capture('claude', 'unknown.after-decline-sample.txt')).mockResolvedValueOnce(capture('claude', 'unknown.after-decline-sample.txt')).mockResolvedValueOnce(capture('claude', 'unknown.after-decline-sample.txt'));
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ turnPhase: 'replying' }));
    expect((await send({ text: 'Hi', force: true })).status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledTimes(2);
  });

  it('is not checked once something was sent, nor for a runtime with no input-box reading', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ turnPhase: 'replying' }));
    expect((await send({ text: 'again' })).status).toBe(202);

    const unknown = fresh();
    const legacy = { ...unknown, provider: 'gemini', runtimeId: 'legacy-unknown', conversations: [{ ...unknown.conversations![0]!, provider: 'gemini', runtimeId: 'legacy-unknown' }] } as ManagedSession;
    vi.mocked(registry.getSession).mockResolvedValueOnce(legacy);
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(legacy);
    expect((await send({ text: 'hello' })).status).toBe(202);
  });
});

// Capability send_queue: one sent before its
// CLI can take it is held by the host, not refused.
describe('queue', () => {
  const capture = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', 'claude', name), 'utf8');
  const launching = () => makeSession({ status: 'launching', provider: null, activeConversationId: null, conversations: [], launchPending: { provider: 'claude', providerSessionId: 'abc', providerLaunchedAt: '2026-01-01T00:00:00Z', previousStatus: 'ready', launchProfile: {} as never } });
  const send = (body: object) => request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send(body);

  it('holds a send to a CLI still starting (202, its stage starting), types nothing', async () => {
    let record = launching();
    vi.mocked(registry.getSession).mockImplementation(async () => record);
    vi.mocked(registry.updateSession).mockImplementation(async (_id, patch) => (record = { ...record, ...patch }));
    const res = await send({ text: '修登入頁', queue: true });
    expect(res.status).toBe(202);
    expect(res.body.queuedSend).toMatchObject({ text: '修登入頁' });
    expect(res.body.deliveryState).toMatchObject({ state: 'starting' });
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    // The same words again are the same message; other words wait.
    expect((await send({ text: '修登入頁', queue: true })).status).toBe(202);
    const other = await send({ text: '別的', queue: true });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('send_already_queued');
    // 取消: its words back.
    const taken = await request(createApp()).delete('/api/sessions/sess-1/queued-send').set('Authorization', auth);
    expect(taken.status).toBe(200);
    expect(taken.body.text).toBe('修登入頁');
    expect(taken.body.session.queuedSend).toBeNull();
  });

  it('a first message to a CLI at its input box goes in at once', async () => {
    const fresh = makeSession();
    let record = { ...fresh, conversations: [{ ...fresh.conversations![0]!, lastUserMessageAt: null }] } as ManagedSession;
    vi.mocked(registry.getSession).mockImplementation(async () => record);
    vi.mocked(registry.updateSession).mockImplementation(async (_id, patch) => (record = { ...record, ...patch }));
    vi.mocked(registry.updateConversation).mockImplementation(async () => record);
    vi.mocked(multiplexer.readScreen).mockResolvedValue(capture('input_ready.2.1.300-update-installed.txt'));
    const res = await send({ text: 'Hi', queue: true });
    expect(res.status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledTimes(1);
    expect(record.queuedSend).toBeNull();
  });

  it('仍要送出 (POST queued-send/force): typed past a screen the host can\'t read, once', async () => {
    const fresh = makeSession();
    let record = { ...fresh, conversations: [{ ...fresh.conversations![0]!, lastUserMessageAt: null }] } as ManagedSession;
    vi.mocked(registry.getSession).mockImplementation(async () => record);
    vi.mocked(registry.updateSession).mockImplementation(async (_id, patch) => (record = { ...record, ...patch }));
    vi.mocked(registry.updateConversation).mockImplementation(async () => record);
    vi.mocked(multiplexer.readScreen).mockResolvedValue(capture('unknown.after-decline-sample.txt'));
    const held = await send({ text: '照樣送出', queue: true });
    expect(held.status).toBe(202);
    expect(held.body.deliveryState).toMatchObject({ state: 'starting' });
    expect(multiplexer.submitText).not.toHaveBeenCalled();

    const forced = await request(createApp()).post('/api/sessions/sess-1/queued-send/force').set('Authorization', auth);
    expect(forced.status).toBe(200);
    expect(multiplexer.submitText).toHaveBeenCalledTimes(1);
    expect(record.queuedSend).toBeNull();
    const again = await request(createApp()).post('/api/sessions/sess-1/queued-send/force').set('Authorization', auth);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('no_queued_send');
    expect(multiplexer.submitText).toHaveBeenCalledTimes(1);
  });

  it('a switch that begins while the send waits its turn at the CLI: held for the next one, nothing typed', async () => {
    let record = makeSession();
    vi.mocked(registry.getSession).mockImplementation(async () => record);
    vi.mocked(registry.updateSession).mockImplementation(async (_id, patch) => (record = { ...record, ...patch }));
    let left!: () => void;
    const leaving = withCliInput('sess-1', () => new Promise<void>((resolve) => { left = resolve; }));
    const sending = send({ text: '交接時送的', queue: true }).then((res) => res);
    // It has been looked at once (not held: the CLI was still its own) and waits.
    await vi.waitFor(() => expect(registry.getSession).toHaveBeenCalled());
    await new Promise((resolve) => setImmediate(resolve));
    record = { ...record, ...launching(), conversations: record.conversations };
    left();
    await leaving;
    const res = await sending;
    expect(res.status).toBe(202);
    expect(res.body.queuedSend).toMatchObject({ text: '交接時送的' });
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('a later send is never held: as before', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(makeSession({ turnPhase: 'replying' }));
    expect((await send({ text: 'again', queue: true })).status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledTimes(1);
    expect(registry.updateSession).not.toHaveBeenCalledWith('sess-1', expect.objectContaining({ queuedSend: expect.anything() }));
  });
});

describe('start-up prompts (workspace trust)', () => {
  const TRUST = [
    'Do you trust the contents of this project?',
    'Antigravity CLI requires permission to read, edit, and execute files here.',
    '> Yes, I trust this folder',
    '  No, exit',
    '  ↑/↓ Navigate · enter Confirm',
  ].join('\n');
  function agySession(overrides: Partial<ManagedSession> = {}): ManagedSession {
    const profile = {
      id: 'native:agy', provider: 'gemini' as const, runtimeId: 'agy' as const, source: 'native' as const,
      home: '/private/agy', conversationRoot: '/private/agy/conversations', delegate: { kind: 'native' as const, executable: 'agy' },
    };
    return makeSession({
      provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: profile }],
      ...overrides,
    });
  }

  // A runtime with no driver here: no start-up prompt the app knows how to read.
  function unknownRuntimeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
    return makeSession({
      provider: 'gemini', runtimeId: 'legacy-unknown',
      conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'legacy-unknown' }],
      ...overrides,
    });
  }

  it('does not type a message into a recognized trust prompt, and says why', async () => {
    const session = agySession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce(TRUST);

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '第一個問題' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('startup_prompt_pending');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(registry.updateSession).toHaveBeenCalledWith(session.id, { startupPrompt: { kind: 'workspace_trust', screenId: 'agy.workspace_trust', detectedAt: expect.any(String) } });
    expect(registry.updateConversation).not.toHaveBeenCalled();
  });

  it('sends normally when the pane shows no recognized prompt', async () => {
    const session = agySession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce('> \n? for shortcuts');
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(agySession({ status: 'ready', turnPhase: 'replying' }));

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'Hi' });

    expect(res.status).toBe(202);
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, 'Hi');
  });

  it('never reads the pane for a runtime without a known start-up prompt', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(unknownRuntimeSession());
    vi.mocked(registry.updateConversation).mockResolvedValueOnce(unknownRuntimeSession({ status: 'ready', turnPhase: 'replying' }));

    await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hello' });

    expect(multiplexer.readScreen).not.toHaveBeenCalled();
  });

  it('answers the prompt with the chosen option, confirming only a positively selected one', async () => {
    const session = agySession({ startupPrompt: { kind: 'workspace_trust', screenId: 'agy.workspace_trust', detectedAt: '2026-09-25T10:00:00.000Z' } });
    vi.mocked(registry.getSession).mockResolvedValue(session);
    // The screen now, the answer's own look before Enter, the look after.
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce(TRUST).mockResolvedValueOnce(TRUST).mockResolvedValueOnce('> \n? for shortcuts');

    const res = await request(createApp()).post('/api/sessions/sess-1/startup-prompt').set('Authorization', auth).send({ choice: 'trust' });

    expect(res.status).toBe(200);
    expect(vi.mocked(multiplexer.sendKey).mock.calls).toEqual([[session.tmuxName, 'Enter']]);
    expect(registry.updateSession).toHaveBeenCalledWith(session.id, { startupPrompt: null });
  });

  it('refuses an answer for a runtime without a known start-up prompt, and validates the choice', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(unknownRuntimeSession());
    expect((await request(createApp()).post('/api/sessions/sess-1/startup-prompt').set('Authorization', auth).send({ choice: 'trust' })).status).toBe(409);
    expect((await request(createApp()).post('/api/sessions/sess-1/startup-prompt').set('Authorization', auth).send({})).status).toBe(400);
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('only gives an answer the screen on the pane takes (an older app answering trust on another screen is turned away)', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(agySession()).mockResolvedValueOnce(agySession());
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce(TRUST).mockResolvedValueOnce('> \n? for shortcuts');
    const maybe = await request(createApp()).post('/api/sessions/sess-1/startup-prompt').set('Authorization', auth).send({ choice: 'maybe' });
    expect(maybe.status).toBe(409);
    expect(maybe.body.code).toBe('no_startup_prompt');
    expect((await request(createApp()).post('/api/sessions/sess-1/startup-prompt').set('Authorization', auth).send({ choice: 'trust' })).status).toBe(409);
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });
});

describe('POST /api/sessions/:id/clear', () => {
  const clear = () => request(createApp()).post('/api/sessions/sess-1/clear').set('Authorization', auth).send();
  function claudeSession(): ManagedSession {
    const profile = {
      id: 'native:claude', provider: 'claude' as const, source: 'native' as const,
      home: '/home/test/.claude', conversationRoot: '/home/test/.claude/projects', args: [],
      delegate: { kind: 'native' as const, executable: 'claude' },
    };
    return makeSession({ launchProfile: profile, conversations: [{ ...makeSession().conversations![0]!, launchProfile: profile }] });
  }

  it('restarts the conversation exactly as a /clear typed into the composer does', async () => {
    const session = claudeSession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(registry.beginPendingClear).mockImplementationOnce(async (_id, attempt) => makeSession({ ...session, status: 'launching', clearPending: attempt }));

    const res = await clear();

    expect(res.status).toBe(202);
    expect(res.body.clearPending).toMatchObject({ phase: 'waiting_exit' });
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '/exit');
    expect(registry.beginPendingClear).toHaveBeenCalledWith(session.id, expect.objectContaining({ conversationId: 'conversation-1' }));
  });

  it('refuses a missing, ended or unlaunched session without touching the pane', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    expect((await clear()).status).toBe(404);
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    expect((await clear()).body.code).toBe('session_dead');
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ provider: null, activeConversationId: null }));
    expect((await clear()).body.code).toBe('no_active_conversation');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
    expect(registry.beginPendingClear).not.toHaveBeenCalled();
  });

  it('never types an exit into a trust prompt on screen', async () => {
    const profile = {
      id: 'native:agy', provider: 'gemini' as const, runtimeId: 'agy' as const, source: 'native' as const,
      home: '/private/agy', conversationRoot: '/private/agy/conversations', delegate: { kind: 'native' as const, executable: 'agy' },
    };
    const session = makeSession({
      provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: profile }],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(multiplexer.readScreen).mockResolvedValueOnce([
      'Do you trust the contents of this project?',
      '> Yes, I trust this folder',
      '  No, exit',
      '  ↑/↓ Navigate · enter Confirm',
    ].join('\n'));

    const res = await clear();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('startup_prompt_pending');
    expect(res.body.error).toContain('new conversation');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
    expect(registry.beginPendingClear).not.toHaveBeenCalled();
  });

  it('refuses a runtime it has no driver for, as the typed /clear does', async () => {
    const profile = {
      id: 'native:x', provider: 'gemini' as const, runtimeId: 'legacy-unknown' as const, source: 'native' as const,
      home: '/private/x', conversationRoot: '/private/x/c', delegate: { kind: 'native' as const, executable: 'x' },
    };
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({
      provider: 'gemini', runtimeId: 'legacy-unknown', launchProfile: profile,
      conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'legacy-unknown', launchProfile: profile }],
    }));
    const res = await clear();
    expect(res.status).toBe(409);
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(registry.beginPendingClear).not.toHaveBeenCalled();
  });
});

// Claude Code 2.1.284 prompts, as captured (test/fixtures/interaction-prompts).
const prompt = (screen: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'interaction-prompts', `claude.${screen}.2.1.284.txt`), 'utf8');

describe('a prompt the CLI waits on holds typed input back', () => {
  it('409s a message while the pane shows a permission, sending nothing', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ turnPhase: 'replying' }));
    vi.mocked(multiplexer.readScreen).mockResolvedValue(prompt('perm-write'));
    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'please wait' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('interaction_pending');
    // Its Enter would have approved the write.
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('409s a message while one is recorded as pending', async () => {
    const pendingInteraction = { kind: 'question' as const, toolUseId: 'pane:x', toolName: 'AskUserQuestion', input: null, detectedAt: '' };
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ turnPhase: 'awaiting_approval', pendingInteraction }));
    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: 'hi' });
    expect(res.body.code).toBe('interaction_pending');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('409s the app\'s /clear too', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ turnPhase: 'replying' }));
    vi.mocked(multiplexer.readScreen).mockResolvedValue(prompt('q-single'));
    const res = await request(createApp()).post('/api/sessions/sess-1/clear').set('Authorization', auth).send({});
    expect(res.body.code).toBe('interaction_pending');
  });
});

describe('POST /api/sessions/:id/interaction', () => {
  const idOf = (screen: string) => interactionId(readClaudeInteraction(prompt(screen))!.screen);

  it('answers the prompt on screen and reads what comes next', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession({ turnPhase: 'awaiting_approval' }));
    vi.mocked(multiplexer.readScreen).mockResolvedValue(prompt('q-single'));
    const res = await request(createApp()).post('/api/sessions/sess-1/interaction').set('Authorization', auth)
      .send({ promptId: idOf('q-single'), option: 1 });
    expect(res.status).toBe(200);
    expect(multiplexer.sendKey).toHaveBeenCalledWith('hestia-sess-1', 'Enter');
    expect(noteControlKey).toHaveBeenCalledWith('sess-1');
    expect(refreshPendingInteraction).toHaveBeenCalledWith('sess-1');
  });

  it('types a free-text answer', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession({ turnPhase: 'awaiting_approval' }));
    const q1 = prompt('q-multi-q1');
    const onRow = (row: number) => q1.replace('❯ 1. 蘋果', '  1. 蘋果').replace(`  ${row}. `, `❯ ${row}. `);
    vi.mocked(multiplexer.readScreen)
      .mockResolvedValueOnce(q1).mockResolvedValueOnce(onRow(2)).mockResolvedValueOnce(onRow(3))
      .mockResolvedValue(prompt('q-multi-q1-typed'));
    const res = await request(createApp()).post('/api/sessions/sess-1/interaction').set('Authorization', auth)
      .send({ promptId: idOf('q-multi-q1'), option: 3, text: '芭樂' });
    expect(res.status).toBe(200);
    expect(multiplexer.typeText).toHaveBeenCalledWith('hestia-sess-1', '芭樂');
    expect(vi.mocked(multiplexer.sendKey).mock.calls.map((call) => call[1])).toEqual(['Down', 'Down', 'Enter']);
  });

  it('leaves a prompt that took its place alone', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession({ turnPhase: 'awaiting_approval' }));
    vi.mocked(multiplexer.readScreen).mockResolvedValue(prompt('q-multi-q3'));
    const res = await request(createApp()).post('/api/sessions/sess-1/interaction').set('Authorization', auth)
      .send({ promptId: idOf('q-multi-q1'), option: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('interaction_changed');
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('409s when no prompt is on screen', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession({ turnPhase: 'replying' }));
    vi.mocked(multiplexer.readScreen).mockResolvedValue(prompt('idle-after'));
    const res = await request(createApp()).post('/api/sessions/sess-1/interaction').set('Authorization', auth)
      .send({ promptId: 'pane:x', option: 1 });
    expect(res.body.code).toBe('no_interaction');
  });

  it('400s a malformed answer', async () => {
    const res = await request(createApp()).post('/api/sessions/sess-1/interaction').set('Authorization', auth).send({ option: 0 });
    expect(res.status).toBe(400);
  });
});

// A send a module takes instead of the CLI (sync/sendTakers.ts): only for a
// client that says it can show that (`takeable`).
describe('POST /api/sessions/:id/messages offered to the modules', () => {
  const agyProfile = {
    id: 'native:agy', provider: 'gemini' as const, runtimeId: 'agy' as const, source: 'native' as const,
    home: '/private/agy', conversationRoot: '/private/agy/conversations', delegate: { kind: 'native' as const, executable: 'agy' },
  };
  const agySession = () => makeSession({
    provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: agyProfile, turnPhase: 'idle',
    conversations: [{ ...makeSession().conversations![0]!, provider: 'gemini', runtimeId: 'agy', providerSessionId: null, launchProfile: agyProfile }],
  });
  // Takes what the shell-commands extension would: a `!` command the CLI doesn't record.
  function takeUnrecordedBang() {
    const offers: OutgoingSendOffer[] = [];
    onTestFinished(addSendTaker('shell-commands', async (send) => {
      offers.push(send);
      return send.text.startsWith('!') && send.bangUnrecorded ? { id: 'run-1' } : null;
    }));
    return offers;
  }

  it('types nothing and leaves the turn as it was when a module takes it', async () => {
    const offers = takeUnrecordedBang();
    const session = agySession();
    vi.mocked(registry.getSession).mockResolvedValue(session);

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '!ls -la', takeable: true });

    expect(res.status).toBe(202);
    expect(res.body.sendTaken).toEqual({ module: 'shell-commands', id: 'run-1' });
    expect(res.body.id).toBe('sess-1');
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.submitPasted).not.toHaveBeenCalled();
    expect(registry.updateConversation).not.toHaveBeenCalled();
    expect(registry.updateSession).not.toHaveBeenCalled();
    expect(offers[0]).toMatchObject({ sessionId: 'sess-1', conversationId: 'conversation-1', text: '!ls -la', runtimeId: 'agy', bangUnrecorded: true });
    // Where the CLI runs, as its account.
    const environment = await offers[0]!.environment();
    expect(environment).toMatchObject({ cwd: '/some/project', env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } });
  });

  it('types it into the CLI as before for a client that doesn\'t say takeable', async () => {
    const offers = takeUnrecordedBang();
    const session = agySession();
    vi.mocked(registry.getSession).mockResolvedValue(session);
    vi.mocked(registry.updateConversation).mockResolvedValue(session);

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '!ls' });

    expect(res.status).toBe(202);
    expect(res.body.sendTaken).toBeUndefined();
    expect(offers).toEqual([]);
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '!ls');
  });

  it('leaves a `!` command to Claude Code, which records it', async () => {
    const offers = takeUnrecordedBang();
    const session = makeSession();
    vi.mocked(registry.getSession).mockResolvedValue(session);
    vi.mocked(registry.updateConversation).mockResolvedValue(session);

    const res = await request(createApp()).post('/api/sessions/sess-1/messages').set('Authorization', auth).send({ text: '!ls', takeable: true });

    expect(res.status).toBe(202);
    expect(res.body.sendTaken).toBeUndefined();
    expect(offers[0]).toMatchObject({ runtimeId: 'claude-code', bangUnrecorded: false });
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '!ls');
  });
});
