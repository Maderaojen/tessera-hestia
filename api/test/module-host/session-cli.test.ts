import { beforeEach, describe, expect, it, vi } from 'vitest';

// A session's CLI as a module drives it (ModuleHost.sessionCli), over a
// session record of the test's own: no tmux, no CLI.

vi.mock('../../src/registry/index.js', () => ({ getSession: vi.fn() }));
vi.mock('../../src/services/transitions.js', () => ({ handOff: vi.fn(), launch: vi.fn() }));
vi.mock('../../src/services/app-send.js', () => ({ interruptReply: vi.fn(async () => {}) }));
vi.mock('../../src/records/session-events.js', () => ({ recordSessionEvent: vi.fn(async () => {}) }));
const registry = await import('../../src/registry/index.js');
const transitions = await import('../../src/services/transitions.js');
const { recordSessionEvent } = await import('../../src/records/session-events.js');
const { moduleSessionCli } = await import('../../src/module-host/session-cli.js');

const session = {
  id: 's1', provider: 'codex', status: 'ready', turnPhase: 'idle', activeConversationId: 'c1',
  conversations: [{
    id: 'c1', provider: 'codex', runtimeId: 'codex-cli', launchProfile: { id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', source: 'native' },
    transcript: { state: 'pending', file: null, identity: null }, lastUserMessageAt: '2026-12-25T10:00:00.000Z',
    turns: [{ index: 0, user: { text: 'hi', at: '2026-12-25T09:00:00.000Z' }, assistant: { text: 'ok', at: '2026-12-25T09:01:00.000Z' } }],
  }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(registry.getSession).mockImplementation(async (id) => (id === 's1' ? session as never : undefined));
});

describe('where a session\'s CLI stands', () => {
  it('its conversation, its account and how recent it is; null when the session is gone', async () => {
    expect(await moduleSessionCli.state('s1')).toMatchObject({
      conversationId: 'c1', running: true, phase: 'idle', switching: false, profileId: 'native:codex',
      lastTurnAt: '2026-12-25T09:01:00.000Z', lastSentAt: '2026-12-25T10:00:00.000Z',
    });
    expect(await moduleSessionCli.state('gone')).toBeNull();
  });

  it('no usage limit while its transcript isn\'t known', async () => {
    expect(await moduleSessionCli.limitHit('s1')).toBeNull();
  });
});

describe('another account\'s CLI in its place', () => {
  it('hands it off by the lifecycle service, written as continuity\'s', async () => {
    vi.mocked(transitions.handOff).mockResolvedValue({ ok: true, permissionMode: 'cli_default', permissionFallbackFrom: 'yolo' } as never);
    const options = { force: true, expectedConversationId: 'c1', permissionMode: 'yolo' as const };
    expect(await moduleSessionCli.handOff('s1', 'native:claude', options)).toEqual({ ok: true });
    expect(transitions.handOff).toHaveBeenCalledWith(session, 'native:claude', options);
    expect(recordSessionEvent).toHaveBeenCalledWith({
      sessionId: 's1', action: 'handoff_force', result: 'ok', source: 'continuity',
      detail: { profileId: 'native:claude', permissionMode: 'cli_default', permissionFallbackFrom: 'yolo' },
    });
  });

  it('a refusal is written with its code and answered in words', async () => {
    vi.mocked(transitions.handOff).mockResolvedValue({ ok: false, status: 409, code: 'turn_in_progress', error: '回覆還沒結束' } as never);
    expect(await moduleSessionCli.handOff('s1', 'native:claude')).toEqual({ ok: false, reason: '回覆還沒結束' });
    expect(recordSessionEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'handoff', result: 'turn_in_progress' }));
  });

  it('nothing for a session that is gone', async () => {
    await expect(moduleSessionCli.handOff('gone', 'native:claude')).rejects.toThrow('session not found');
    expect(transitions.handOff).not.toHaveBeenCalled();
  });

  it('starts one in a tmux whose CLI quit', async () => {
    vi.mocked(transitions.launch).mockResolvedValue({ ok: true, permissionMode: 'yolo' } as never);
    expect(await moduleSessionCli.relaunch('s1', 'native:codex', { permissionMode: 'yolo' })).toEqual({ ok: true });
    expect(transitions.launch).toHaveBeenCalledWith('s1', { profileId: 'native:codex', permissionMode: 'yolo' });
    expect(recordSessionEvent).toHaveBeenCalledWith({
      sessionId: 's1', action: 'handoff_relaunch', result: 'ok', source: 'continuity', detail: { profileId: 'native:codex', permissionMode: 'yolo' },
    });
  });
});
