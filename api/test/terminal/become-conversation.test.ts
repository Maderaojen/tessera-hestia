import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The record's side of a terminal session becoming a conversation (ADR 0080,
// registry/index.ts becomeConversationFromTerminal): one write, once, never back.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));

let stateDir: string;
let registry: typeof import('../../src/registry/index.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-terminal-conversation-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../../src/registry/index.js');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ID = '60b0002e-474c-4264-9609-b462b98b465b';
const FILE = '/h/projects/-w-p/x.jsonl';
const profile = { id: 'native:claude', provider: 'claude' as const, runtimeId: 'claude-code' as const, source: 'native' as const, home: '/h', conversationRoot: '/h/projects', args: [], delegate: { kind: 'native' as const, executable: 'claude' } };
const turns = [{ user: { text: 'hi', at: '2026-11-15T14:13:00.000Z' }, assistant: { text: 'hello', at: '2026-11-15T14:13:01.000Z' } }] as never;
const input = { provider: 'claude' as const, runtimeId: 'claude-code' as const, launchProfile: profile, providerSessionId: ID, transcriptFile: FILE, turns };

async function terminalSession() {
  const created = await registry.createSession('/w/p', 'p1', 4);
  return (await registry.updateSession(created.id, { sessionKind: 'terminal', terminalCommand: 'claude', terminalSecret: false, alias: 'my shell' }))!;
}

describe('a terminal session becoming its conversation', () => {
  it('turns in one write: kind, CLI, a bound conversation with its turns, ready; name and tmux kept', async () => {
    const { toPublicManagedSession } = await import('../../src/session-dto/index.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = await terminalSession();
    expect(toPublicManagedSession(before).kind).toBe('terminal');
    const after = (await registry.becomeConversationFromTerminal(before.id, input))!;
    expect(after).toMatchObject({
      id: before.id, tmuxName: before.tmuxName, alias: 'my shell', sessionNumber: 4,
      sessionKind: 'conversation', status: 'ready', turnPhase: 'idle', provider: 'claude', runtimeId: 'claude-code',
      providerSessionId: ID, providerSessionFile: FILE, terminalCommand: null, lastUserMessageText: 'hi',
    });
    const conversation = after.conversations!.at(-1)!;
    expect(conversation).toMatchObject({ startReason: 'terminal', providerSessionId: ID, transcriptTurnOffset: 0, transcript: { state: 'resolved', file: FILE, identity: 'pinned_id' } });
    expect(conversation.turns).toHaveLength(1);
    expect(after.activeConversationId).toBe(conversation.id);
    // idle → ready is a move the lifecycle knows.
    expect(warn).not.toHaveBeenCalled();
    const dto = toPublicManagedSession(after);
    expect([dto.kind, dto.terminal]).toEqual(['conversation', null]);
    expect(dto.conversations.at(-1)!.startReason).toBe('terminal');
  });

  it('only once, never back, and not for a terminal that ended or a conversation session', async () => {
    const terminal = await terminalSession();
    await registry.becomeConversationFromTerminal(terminal.id, input);
    // Already a conversation: nothing more.
    expect(await registry.becomeConversationFromTerminal(terminal.id, input)).toBeNull();
    const conversation = await registry.createSession('/w/p', 'p1', 5);
    expect(await registry.becomeConversationFromTerminal(conversation.id, input)).toBeNull();
    const ended = await terminalSession();
    await registry.updateSession(ended.id, { status: 'dead' });
    expect(await registry.becomeConversationFromTerminal(ended.id, input)).toBeNull();
    expect((await registry.getSession(ended.id))!.sessionKind).toBe('terminal');
    expect(await registry.becomeConversationFromTerminal('00000000-0000-4000-8000-000000000000', input)).toBeUndefined();
  });

  it('a restart for its full state resumes the very conversation running, and only as a restart', async () => {
    const terminal = await terminalSession();
    const after = (await registry.becomeConversationFromTerminal(terminal.id, input))!;
    const conversationId = after.activeConversationId!;
    const claim = {
      attemptId: 'a1', conversationId, targetConversationId: conversationId, newProviderSessionId: ID, launchArgv: ['claude', '--resume', ID],
      startedAt: '2026-11-16T00:00:00.000Z', previousStatus: 'ready' as const, previousTurnPhase: 'idle' as const, phase: 'waiting_exit' as const,
      launchStartedAt: null, exitProvider: 'claude' as const, exitRequestedAt: '2026-11-16T00:00:00.000Z',
    };
    // A plain switch never targets the conversation running.
    expect(await registry.beginConversationSwitch(after.id, claim)).toBeNull();
    const pending = (await registry.beginConversationSwitch(after.id, claim, { restart: true }))!;
    expect(pending.clearPending).toMatchObject({ targetConversationId: conversationId, operation: 'conversation_switch' });
    registry.releaseClearAttempt(after.id, 'a1');
    await registry.beginPendingClearLaunch(after.id, 'a1');
    const resumed = (await registry.commitPendingClear(after.id, 'a1'))!;
    expect(resumed).toMatchObject({ status: 'ready', activeConversationId: conversationId, clearPending: null, providerSessionId: ID });
    expect(resumed.conversations).toHaveLength(after.conversations!.length);
    expect(resumed.conversations!.at(-1)).toMatchObject({ id: conversationId, endedAt: null, startReason: 'terminal' });
    expect(resumed.turns).toHaveLength(1);
  });

  it('whether its CLI is unresolved is kept only on a terminal session, and cleared as it turns', async () => {
    const terminal = await terminalSession();
    await registry.markTerminalCliUnresolved(terminal.id, true);
    expect((await registry.getSession(terminal.id))!.terminalCliUnresolved).toBe(true);
    const { toPublicManagedSession } = await import('../../src/session-dto/index.js');
    expect(toPublicManagedSession((await registry.getSession(terminal.id))!).terminal).toMatchObject({ cliUnresolved: true });
    const after = (await registry.becomeConversationFromTerminal(terminal.id, input))!;
    expect(after.terminalCliUnresolved).toBe(false);
    await registry.markTerminalCliUnresolved(terminal.id, true);
    expect((await registry.getSession(terminal.id))!.terminalCliUnresolved).toBe(false);
  });
});
