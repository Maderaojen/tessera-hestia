import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 重新開啟 for a terminal session whose tmux ended unexpectedly
// (services/transitions.ts reopenTerminal, capability session_end): a new
// shell in the same folder, on the same record, with no CLI.

vi.mock('../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  sessionPresence: vi.fn(async () => 'gone'),
  serverRunning: vi.fn(async () => false),
}));

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let service: typeof import('../src/services/sessions.js');
let transitions: typeof import('../src/services/transitions.js');
let tmux: typeof import('../src/multiplexer/index.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-terminal-reopen-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  service = await import('../src/services/sessions.js');
  transitions = await import('../src/services/transitions.js');
  tmux = await import('../src/multiplexer/index.js');
  vi.mocked(tmux.sessionPresence).mockResolvedValue('gone');
  vi.mocked(tmux.serverRunning).mockResolvedValue(false);
  vi.mocked(tmux.listSessionNames).mockResolvedValue([]);
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  vi.resetAllMocks();
});

async function lostTerminal(cwd = stateDir) {
  const project = await (await import('../src/project-store/index.js')).createProject('p');
  const session = await service.createSession(cwd, project.id, { kind: 'terminal' });
  await service.reconcileWithTmux();
  return session;
}

describe('reopening a terminal session', () => {
  it('opens a new shell in the same folder on the same record: running again, its end forgotten', async () => {
    const session = await lostTerminal();
    expect(await registry.getSession(session.id)).toMatchObject({ status: 'dead', endedBy: 'lost' });
    vi.mocked(tmux.openSession).mockClear();
    const result = await transitions.reopenTerminal(session.id);
    expect(result).toMatchObject({ ok: true, status: 200, session: { id: session.id, status: 'idle', endedBy: null } });
    expect(tmux.openSession).toHaveBeenCalledWith(session.tmuxName, stateDir, {});
    expect(await registry.getSession(session.id)).toMatchObject({ status: 'idle', endedBy: null, provider: null, sessionKind: 'terminal' });
  });

  it('refuses a session that runs, a conversation session, a folder that is gone, an unknown id', async () => {
    const session = await lostTerminal();
    vi.mocked(tmux.sessionPresence).mockResolvedValueOnce('present');
    expect(await transitions.reopenTerminal(session.id)).toMatchObject({ ok: false, status: 409, code: 'terminal_not_ended' });

    const project = await (await import('../src/project-store/index.js')).createProject('q');
    const conversation = await service.createSession(stateDir, project.id);
    expect(await transitions.reopenTerminal(conversation.id)).toMatchObject({ ok: false, status: 409, code: 'not_terminal_session' });

    const moved = await lostTerminal(path.join(stateDir, 'moved-away'));
    expect(await transitions.reopenTerminal(moved.id)).toMatchObject({ ok: false, status: 409, code: 'recovery_cwd_missing' });
    expect(await transitions.reopenTerminal('unknown')).toMatchObject({ ok: false, status: 404, code: 'not_found' });
  });

  it('says so when tmux could not open it, and leaves the record ended', async () => {
    const session = await lostTerminal();
    vi.mocked(tmux.openSession).mockRejectedValueOnce(new Error('no tmux'));
    expect(await transitions.reopenTerminal(session.id)).toMatchObject({ ok: false, status: 409, code: 'recovery_tmux_failed' });
    expect(await registry.getSession(session.id)).toMatchObject({ status: 'dead', endedBy: 'lost' });
  });

  it('ends the new shell again when the record was trashed meanwhile', async () => {
    const session = await lostTerminal();
    vi.mocked(tmux.openSession).mockImplementationOnce(async () => { await registry.trashSession(session.id); });
    expect(await transitions.reopenTerminal(session.id)).toMatchObject({ ok: false, code: 'recovery_state_changed' });
    expect(tmux.closeSession).toHaveBeenCalledWith(session.tmuxName);
  });
});
