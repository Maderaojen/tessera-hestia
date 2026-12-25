import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import type { ManagedSession } from '../../src/records/types.js';

// POST /sessions/:id/terminal/input (capability terminal_session): a terminal session's composer and key
// row, into its pane through the snapshot transport.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  typeText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  pasteText: vi.fn(async () => {}),
  maxTypedBytes: () => 8 * 1024,
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'C-c'],
}));

vi.mock('../../src/registry/index.js', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(),
  updateSession: vi.fn(),
  reconcile: vi.fn(async () => {}),
}));

vi.mock('../../src/records/session-events.js', () => ({ recordSessionEvent: vi.fn(async () => {}) }));

// 重新開啟's own rules are services/transitions.ts's (test/services-terminal-reopen.test.ts).
vi.mock('../../src/services/transitions.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/services/transitions.js')>(),
  reopenTerminal: vi.fn(),
}));

// The manual pick's own rules are terminal/cli-conversation.ts's (test/terminal/cli-conversation.test.ts).
vi.mock('../../src/terminal/cli-conversation.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/terminal/cli-conversation.js')>(),
  terminalCliCandidates: vi.fn(),
  becomeChosenConversation: vi.fn(),
}));

const registry = await import('../../src/registry/index.js');
const cliConversation = await import('../../src/terminal/cli-conversation.js');
const multiplexer = await import('../../src/multiplexer/index.js');
const events = await import('../../src/records/session-events.js');
const transitions = await import('../../src/services/transitions.js');

function makeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 'sess-1',
    tmuxName: 'hestia-sess-1',
    cwd: '/some/project',
    projectId: 'proj-1',
    alias: null,
    createdAt: '2026-01-01T00:00:00Z',
    provider: null,
    providerSessionId: null,
    providerSessionFile: null,
    providerLaunchedAt: null,
    status: 'idle',
    lastUserMessageAt: null,
    lastUserMessageText: null,
    deliveryUnconfirmedText: null,
    lastError: null,
    pendingInteraction: null,
    turns: [],
    turnsSourceFile: null,
    sessionKind: 'terminal',
    ...overrides,
  };
}

let auth: string;
beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
});
afterEach(() => {
  vi.clearAllMocks();
});

function input(body: unknown) {
  return request(createApp()).post('/api/sessions/sess-1/terminal/input').set('Authorization', auth).send(body as object);
}

describe('POST /api/sessions/:id/terminal/input', () => {
  it('types a line and presses Enter', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    const res = await input({ text: 'echo hi' });
    expect(res.status).toBe(204);
    expect(multiplexer.typeText).toHaveBeenCalledWith('hestia-sess-1', 'echo hi');
    expect(multiplexer.sendKey).toHaveBeenCalledWith('hestia-sess-1', 'Enter');
    expect(multiplexer.pasteText).not.toHaveBeenCalled();
  });

  it('types without Enter when enter is false (Tab completes what was typed)', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    await input({ text: 'cd Doc', enter: false });
    expect(multiplexer.typeText).toHaveBeenCalledWith('hestia-sess-1', 'cd Doc');
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('puts several lines in as one paste, line breaks as a terminal sends them, then Enter', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    await input({ text: 'echo one\r\necho two\n\n' });
    expect(multiplexer.pasteText).toHaveBeenCalledWith('hestia-sess-1', 'echo one\necho two');
    expect(multiplexer.typeText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).toHaveBeenCalledWith('hestia-sess-1', 'Enter');
  });

  it('pastes a single line too long for send-keys', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    await input({ text: 'x'.repeat(9000) });
    expect(multiplexer.pasteText).toHaveBeenCalledTimes(1);
  });

  it('sends the key row by tmux key names, q as the letter', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    for (const key of ['C-c', 'Tab', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Enter']) {
      expect((await input({ key })).status).toBe(204);
      expect(multiplexer.sendKey).toHaveBeenLastCalledWith('hestia-sess-1', key);
    }
    await input({ key: 'q' });
    expect(multiplexer.typeText).toHaveBeenCalledWith('hestia-sess-1', 'q');
  });

  it('keeps no text: a line is recorded by its length only, a key not at all', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    await input({ text: 'hunter2' });
    await input({ key: 'Enter' });
    expect(events.recordSessionEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(events.recordSessionEvent).mock.calls)).not.toContain('hunter2');
  });

  it('400s on what it does not take, before looking the session up', async () => {
    for (const body of [{}, { text: '' }, { key: 'F1' }, { key: 'C-d' }, { text: 'a', key: 'Enter' }, { text: 'a\0b' }, { text: 'x'.repeat(20_001) }, { text: 'ls', submit: true }]) {
      const res = await input(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    }
    expect(registry.getSession).not.toHaveBeenCalled();
  });

  it('404s for an unknown session', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    expect((await input({ text: 'ls' })).status).toBe(404);
  });

  it('409s not_terminal_session for a conversation session, even one whose CLI exited, sending nothing', async () => {
    for (const session of [makeSession({ sessionKind: undefined, provider: 'claude', status: 'ready' }), makeSession({ sessionKind: undefined })]) {
      vi.mocked(registry.getSession).mockResolvedValueOnce(session);
      const res = await input({ text: 'rm -rf build' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('not_terminal_session');
    }
    expect(multiplexer.typeText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('410s session_dead once the tmux ended', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const res = await input({ key: 'Enter' });
    expect(res.status).toBe(410);
    expect(res.body.code).toBe('session_dead');
  });

  it('410s pane_gone when tmux refuses', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(multiplexer.typeText).mockRejectedValueOnce(new Error("can't find pane"));
    const res = await input({ text: 'ls' });
    expect(res.status).toBe(410);
    expect(res.body.code).toBe('pane_gone');
  });
});

describe('POST /api/sessions/:id/terminal/reopen', () => {
  const reopen = () => request(createApp()).post('/api/sessions/sess-1/terminal/reopen').set('Authorization', auth).send();

  it('answers with the session running again, and logs it', async () => {
    vi.mocked(transitions.reopenTerminal).mockResolvedValueOnce({ ok: true, status: 200, session: makeSession({ status: 'idle' }) });
    const res = await reopen();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 'sess-1', activity: 'not_started', kind: 'terminal', endedBy: null });
    expect(transitions.reopenTerminal).toHaveBeenCalledWith('sess-1');
    expect(events.recordSessionEvent).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-1', action: 'terminal_reopen', result: 'ok' }));
  });

  it('passes a refusal on with its code', async () => {
    vi.mocked(transitions.reopenTerminal).mockResolvedValueOnce({ ok: false, status: 409, code: 'terminal_not_ended', error: 'its tmux still runs' });
    const res = await reopen();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('terminal_not_ended');
  });
});

describe('picking the conversation of a terminal session\'s CLI (terminal_cli_manual)', () => {
  let auth: string;
  beforeEach(() => { auth = `Bearer ${issueSessionToken()}`; });
  afterEach(() => vi.resetAllMocks());
  const terminal = () => makeSession({ sessionKind: 'terminal', terminalCommand: 'claude', terminalCliUnresolved: true } as Partial<ManagedSession>);

  it('lists what the CLI may hold', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(terminal());
    vi.mocked(cliConversation.terminalCliCandidates).mockResolvedValue({ runtimeId: 'claude-code', notStarted: false, conversations: [{ providerSessionId: 'x', title: 'hi', lastUserMessage: null, updatedAt: null }] });
    const response = await request(createApp()).get('/api/sessions/sess-1/terminal/conversations').set('Authorization', auth);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ runtimeId: 'claude-code', notStarted: false, conversations: [{ providerSessionId: 'x', title: 'hi', lastUserMessage: null, updatedAt: null }] });
    vi.mocked(cliConversation.terminalCliCandidates).mockResolvedValue({ refused: 'terminal_no_cli' });
    const none = await request(createApp()).get('/api/sessions/sess-1/terminal/conversations').set('Authorization', auth);
    expect([none.status, none.body.code]).toEqual([409, 'terminal_no_cli']);
  });

  it('turns into the one picked and answers with the session; a refusal keeps it a terminal', async () => {
    const turned = makeSession({ sessionKind: 'conversation', provider: 'claude', status: 'ready' } as Partial<ManagedSession>);
    vi.mocked(registry.getSession).mockResolvedValueOnce(terminal()).mockResolvedValueOnce(turned);
    vi.mocked(cliConversation.becomeChosenConversation).mockResolvedValue({ ok: true });
    const response = await request(createApp()).post('/api/sessions/sess-1/terminal/become-conversation').set('Authorization', auth).send({ providerSessionId: 'x' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: 'sess-1', kind: 'conversation' });
    expect(cliConversation.becomeChosenConversation).toHaveBeenCalledWith(expect.objectContaining({ id: 'sess-1' }), 'x');

    vi.mocked(registry.getSession).mockResolvedValue(terminal());
    vi.mocked(cliConversation.becomeChosenConversation).mockResolvedValue({ ok: false, refused: 'terminal_conversation_unknown' });
    const unknown = await request(createApp()).post('/api/sessions/sess-1/terminal/become-conversation').set('Authorization', auth).send({ providerSessionId: 'y' });
    expect([unknown.status, unknown.body.code]).toEqual([409, 'terminal_conversation_unknown']);
    const bad = await request(createApp()).post('/api/sessions/sess-1/terminal/become-conversation').set('Authorization', auth).send({});
    expect(bad.status).toBe(400);
  });
});

