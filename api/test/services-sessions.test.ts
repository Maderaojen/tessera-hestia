import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  sessionPresence: vi.fn(async () => 'present'),
  serverRunning: vi.fn(async () => true),
  sessionLiveness: vi.fn(async () => 'unknown'),
  workingDirectory: vi.fn(async () => null),
}));

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let service: typeof import('../src/services/sessions.js');
let tmux: typeof import('../src/multiplexer/index.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-session-service-test-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  service = await import('../src/services/sessions.js');
  tmux = await import('../src/multiplexer/index.js');
  // tmux confirms each session the list missed is gone (reconcileWithTmux).
  vi.mocked(tmux.sessionPresence).mockResolvedValue('gone');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  // Reset, not just clear: the tmux mock outlives vi.resetModules, so a
  // one-off implementation a test queued but never used would otherwise
  // fire in whichever test runs next.
  vi.resetAllMocks();
});

// A session belongs to a live project, which numbers it
// (projectStore.reserveSessionNumber); an unknown id is refused.
const newProject = async () => (await import('../src/project-store/index.js')).createProject('p');

describe('session service', () => {
  it('opens the tmux, then records the session under the same name', async () => {
    const project = await newProject();
    const session = await service.createSession('/some/project', project.id);
    expect(session.tmuxName).toBe(registry.tmuxNameFor(session.id));
    expect(tmux.openSession).toHaveBeenCalledWith(session.tmuxName, '/some/project', undefined);
    expect(await registry.getSession(session.id)).toEqual(session);
  });

  it("records a new session on this install's own tmux server, and finds each one's", async () => {
    const project = await newProject();
    const session = await service.createSession('/some/project', project.id);
    expect(session.tmuxSocket).toBe('hestia');
    expect(await registry.tmuxSocketFor(session.tmuxName)).toBe('hestia');
    // Opened before the own server: the default one, until it is reopened.
    await registry.updateSession(session.id, { tmuxSocket: null });
    expect(await registry.tmuxSocketFor(session.tmuxName)).toBeNull();
    // Not recorded yet (being opened now): the own server.
    expect(await registry.tmuxSocketFor('hestia-not-yet')).toBe('hestia');
  });

  it('takes an id chosen beforehand and variables for its tmux (a delegation\'s)', async () => {
    const project = await newProject();
    const id = '0f2c63c4-5a0e-4a52-9f0c-1b6a3c2d4e5f';
    const session = await service.createSession('/some/project', project.id, { id, env: { HESTIA_DELEGATION_ID: 'ab12cd34' } });
    expect(session.id).toBe(id);
    expect(tmux.openSession).toHaveBeenCalledWith(registry.tmuxNameFor(id), '/some/project', { HESTIA_DELEGATION_ID: 'ab12cd34' });
  });

  it('records where a branch line\'s session was forked from, once', async () => {
    const project = await newProject();
    const forkOrigin = { forkId: 'f1f1f1f1', fromSessionId: 'main', fromConversationId: 'c1', sharedFolder: false };
    const session = await service.createSession('/some/project-fork', project.id, { env: { HESTIA_FORK_ID: 'f1f1f1f1' }, forkOrigin });
    expect(session.forkOrigin).toEqual(forkOrigin);
    expect((await registry.getSession(session.id))?.forkOrigin).toEqual(forkOrigin);
    expect((await service.createSession('/some/project', project.id)).forkOrigin).toBeUndefined();
  });

  it('records which delegation a delegate\'s session works on', async () => {
    const project = await newProject();
    const delegationOrigin = { delegationId: 'ab12cd34', fromSessionId: 'main', fromConversationId: 'c1' };
    const session = await service.createSession('/some/project-delegate', project.id, { env: { HESTIA_DELEGATION_ID: 'ab12cd34' }, delegationOrigin });
    expect(session.delegationOrigin).toEqual(delegationOrigin);
    expect((await registry.getSession(session.id))?.delegationOrigin).toEqual(delegationOrigin);
    expect(session.forkOrigin).toBeUndefined();
  });

  it('records nothing when the tmux could not be opened', async () => {
    const project = await newProject();
    vi.mocked(tmux.openSession).mockRejectedValueOnce(new Error('no tmux'));
    await expect(service.createSession('/some/project', project.id)).rejects.toThrow('no tmux');
    expect(await registry.listSessions()).toEqual([]);
  });

  it('refuses an unknown project before opening any tmux', async () => {
    await expect(service.createSession('/some/project', 'no-such-project')).rejects.toThrow('project not found');
    expect(tmux.openSession).not.toHaveBeenCalled();
    expect(await registry.listSessions()).toEqual([]);
  });

  it('opens a session in no project (the inbox): numbered after the inbox\'s own, its folder added to no project', async () => {
    const projectStore = await import('../src/project-store/index.js');
    const first = await service.createSession('/Downloads', projectStore.INBOX_PROJECT_ID, { draftLaunch: { createdProject: false } });
    const second = await service.createSession('/tmp/scratch', projectStore.INBOX_PROJECT_ID);
    expect([first.projectId, first.sessionNumber, second.sessionNumber]).toEqual(['inbox', 1, 2]);
    expect(first.draftLaunch).toEqual({ createdProject: false });
    expect(await projectStore.listProjects()).toEqual([]);
  });

  it("leaves the project's folders as they are, wherever its sessions start (docs/plans/project-roots.md rule 5)", async () => {
    const projectStore = await import('../src/project-store/index.js');
    const project = await projectStore.createProject('p');
    await service.createSession('/work/a', project.id);
    await service.createSession('/work/b', project.id, { draftLaunch: { createdProject: false } });
    const kept = await projectStore.getProject(project.id);
    expect([kept?.root, kept?.links]).toEqual([null, []]);
  });

  it('kills the tmux, ends its turn like a tmux that died, and moves the record to the trash', async () => {
    const project = await newProject();
    const session = await service.createSession('/some/project', project.id);
    await registry.updateSession(session.id, { status: 'ready', turnPhase: 'replying', paneActivity: 'busy' });
    await service.removeSession(session.id);
    expect(tmux.closeSession).toHaveBeenCalledWith(session.tmuxName);
    expect(await registry.getSession(session.id)).toBeUndefined();
    expect(await registry.getSessionRecord(session.id)).toMatchObject({ status: 'dead', paneActivity: 'unknown', deletedAt: expect.any(String) });
    // Unknown, or already in the trash: nothing to do.
    await service.removeSession('unknown');
    await service.removeSession(session.id);
    expect(tmux.closeSession).toHaveBeenCalledTimes(1);
  });

  it('still counts a session recorded under the legacy fabrica- prefix as running', async () => {
    const project = await newProject();
    const session = await service.createSession('/a', project.id);
    const legacyName = `fabrica-${session.id}`;
    await registry.updateSession(session.id, { tmuxName: legacyName });
    vi.mocked(tmux.listSessionNames).mockImplementationOnce(async (alsoOwned) => (alsoOwned?.has(legacyName) ? [legacyName] : []));

    expect(await service.reconcileWithTmux()).toEqual([]);
    expect((await registry.getSession(session.id))?.status).toBe('idle');
  });

  it('marks sessions whose tmux is gone dead and ends their turn', async () => {
    const project = await newProject();
    const gone = await service.createSession('/a', project.id);
    const alive = await service.createSession('/b', project.id);
    await registry.updateSession(gone.id, { status: 'ready', turnPhase: 'replying', paneActivity: 'busy' });
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([alive.tmuxName]);

    const died = await service.reconcileWithTmux();

    // Whatever the registry records counts as ours, whichever prefix it has.
    expect(tmux.listSessionNames).toHaveBeenLastCalledWith(new Set([gone.tmuxName, alive.tmuxName]));
    expect(died.map((session) => session.id)).toEqual([gone.id]);
    expect(await registry.getSession(gone.id)).toMatchObject({ status: 'dead', paneActivity: 'unknown' });
    expect((await registry.getSession(alive.id))?.status).toBe('idle');
  });

  it('logs a tmux found gone, but not one the app just ended itself', async () => {
    const project = await newProject();
    const external = await service.createSession('/a', project.id);
    const ours = await service.createSession('/b', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(false);

    await service.reconcileWithTmux({ endedByApp: ours.id });

    const { readFile } = await import('node:fs/promises');
    const logged = (await readFile(path.join(stateDir, 'session-events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(logged).toEqual([
      expect.objectContaining({ sessionId: external.id, action: 'tmux_gone', source: 'reconcile', detail: { tmuxName: external.tmuxName, serverRunning: false, endedBy: 'lost' } }),
    ]);
  });

  // 2026-12-13, dev host: sessions alive for days, their CLI running, were
  // marked dead (endedBy 'exit') when one list of the panes missed them.
  it("keeps a session the list missed while tmux still has it, and says so in the log", async () => {
    const project = await newProject();
    const missed = await service.createSession('/a', project.id);
    const gone = await service.createSession('/b', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.sessionPresence).mockImplementation(async (name) => (name === missed.tmuxName ? 'present' : 'gone'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const died = await service.reconcileWithTmux();

    expect(died.map((session) => session.id)).toEqual([gone.id]);
    expect((await registry.getSession(missed.id))?.status).toBe('idle');
    // Asked of tmux itself, never answered from a poll pass's list.
    expect(tmux.sessionPresence).toHaveBeenCalledWith(missed.tmuxName, { fresh: true });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('reconcile_list_missed'));
    expect(warn.mock.calls.flat().join(' ')).toContain(missed.tmuxName);
  });

  it('keeps a session tmux cannot answer for (neither present nor gone)', async () => {
    const project = await newProject();
    const unclear = await service.createSession('/a', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.sessionPresence).mockResolvedValue('unknown');
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await service.reconcileWithTmux()).toEqual([]);
    expect((await registry.getSession(unclear.id))?.status).toBe('idle');
  });

  it('ends nothing when tmux cannot list its sessions', async () => {
    const project = await newProject();
    const session = await service.createSession('/a', project.id);
    vi.mocked(tmux.listSessionNames).mockRejectedValueOnce(new Error('lost server'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});

    expect(await service.reconcileWithTmux()).toEqual([]);
    expect((await registry.getSession(session.id))?.status).toBe('idle');
  });

  it('reconciles a session before anything is sent once tmux confirms it is gone', async () => {
    const project = await newProject();
    const session = await service.createSession('/a', project.id);
    vi.mocked(tmux.sessionPresence).mockResolvedValueOnce('present');
    expect(await service.endIfTmuxGone(session)).toBe(false);
    vi.mocked(tmux.sessionPresence).mockResolvedValueOnce('unknown');
    expect(await service.endIfTmuxGone(session)).toBe(false);
    expect((await registry.getSession(session.id))?.status).toBe('idle');

    vi.mocked(tmux.sessionPresence).mockResolvedValueOnce('gone');
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    expect(await service.endIfTmuxGone(session)).toBe(true);
    expect((await registry.getSession(session.id))?.status).toBe('dead');
  });
});

// A session marked dead while its tmux, and its CLI in it, kept running
// (2026-12-13: ten such records on the dev host, from lists that missed
// them): the reconcile finds it again and it runs on.
describe('a session found running again', () => {
  async function events(): Promise<{ action: string; sessionId: string; source?: string; detail?: Record<string, unknown> }[]> {
    const { readFile } = await import('node:fs/promises');
    return (await readFile(path.join(stateDir, 'session-events.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  }
  async function falselyDead(endedBy: 'exit' | 'lost' | 'app', cwd = '/work/a') {
    const project = await newProject();
    const created = await service.createSession(cwd, project.id);
    await registry.updateSession(created.id, { provider: 'claude', runtimeId: 'claude-code', providerSessionId: 'p1' });
    await registry.markTmuxGone(new Set([created.tmuxName]), () => endedBy);
    return (await registry.getSession(created.id))!;
  }

  it('is running again when its tmux is there with its CLI alive in its own folder, and says so', async () => {
    const dead = await falselyDead('exit');
    vi.mocked(tmux.listSessionNames).mockResolvedValue([dead.tmuxName]);
    vi.mocked(tmux.sessionLiveness).mockResolvedValue('alive');
    vi.mocked(tmux.workingDirectory).mockResolvedValue('/work/a');

    await service.reconcileWithTmux();

    expect(await registry.getSession(dead.id)).toMatchObject({ status: 'ready', turnPhase: 'idle', endedBy: null });
    expect(tmux.sessionLiveness).toHaveBeenCalledWith(dead.tmuxName, { commands: ['claude'], wrappers: [] });
    expect(await events()).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: dead.id, action: 'tmux_found', source: 'reconcile' }),
    ]));
  });

  it("stays dead unless that is certain: its CLI not known alive, another folder, the app's own end, no tmux", async () => {
    const unknown = await falselyDead('lost');
    vi.mocked(tmux.listSessionNames).mockResolvedValue([unknown.tmuxName]);
    vi.mocked(tmux.workingDirectory).mockResolvedValue('/work/a');
    vi.mocked(tmux.sessionLiveness).mockResolvedValue('unknown');
    await service.reconcileWithTmux();
    expect((await registry.getSession(unknown.id))?.status).toBe('dead');

    vi.mocked(tmux.sessionLiveness).mockResolvedValue('alive');
    vi.mocked(tmux.workingDirectory).mockResolvedValue('/elsewhere');
    await service.reconcileWithTmux();
    expect((await registry.getSession(unknown.id))?.status).toBe('dead');

    const closed = await falselyDead('app');
    vi.mocked(tmux.listSessionNames).mockResolvedValue([closed.tmuxName]);
    vi.mocked(tmux.workingDirectory).mockResolvedValue('/work/a');
    await service.reconcileWithTmux();
    expect((await registry.getSession(closed.id))?.status).toBe('dead');

    const gone = await falselyDead('exit');
    vi.mocked(tmux.listSessionNames).mockResolvedValue([]);
    await service.reconcileWithTmux();
    expect((await registry.getSession(gone.id))?.status).toBe('dead');
    expect((await events()).filter((event) => event.action === 'tmux_found')).toEqual([]);
  });
});

// Why a tmux ended, and what follows (session-end/policy.ts, ADR 0062).
describe('how a session ends', () => {
  async function events(): Promise<{ action: string; sessionId: string; detail?: Record<string, unknown> }[]> {
    const { readFile } = await import('node:fs/promises');
    return (await readFile(path.join(stateDir, 'session-events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  }

  it("records 'exit' when only the session went (its server still runs), 'lost' when the server went too", async () => {
    const project = await newProject();
    const exited = await service.createSession('/a', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(true);
    await service.reconcileWithTmux();
    expect(await registry.getSession(exited.id)).toMatchObject({ status: 'dead', endedBy: 'exit' });
    // Asked of the server the session was on.
    expect(tmux.serverRunning).toHaveBeenCalledWith('hestia');

    const lost = await service.createSession('/b', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(false);
    await service.reconcileWithTmux();
    expect(await registry.getSession(lost.id)).toMatchObject({ status: 'dead', endedBy: 'lost' });
    // Already dead: not marked again, its reason kept.
    expect((await registry.getSession(exited.id))?.endedBy).toBe('exit');
  });

  it("records 'app' for the tmux the app ended itself, and nothing when tmux can't say whether the server runs", async () => {
    const project = await newProject();
    const ours = await service.createSession('/a', project.id);
    const unclear = await service.createSession('/b', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(null);
    await service.reconcileWithTmux({ endedByApp: ours.id });
    expect((await registry.getSession(ours.id))?.endedBy).toBe('app');
    expect((await registry.getSession(unclear.id))?.endedBy).toBeNull();
  });

  it("moves a terminal session whose own shell exited to the trash, and says why", async () => {
    const project = await newProject();
    const terminal = await service.createSession('/a', project.id, { kind: 'terminal' });
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(true);
    await service.reconcileWithTmux();
    expect(await registry.getSession(terminal.id)).toBeUndefined();
    expect(await registry.getSessionRecord(terminal.id)).toMatchObject({ status: 'dead', endedBy: 'exit', deletedAt: expect.any(String) });
    expect(await events()).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: terminal.id, action: 'trash', source: 'reconcile', detail: { endedBy: 'exit' } }),
    ]));
  });

  it('keeps a terminal session whose server was lost, and a conversation session however it ended', async () => {
    const project = await newProject();
    const lostTerminal = await service.createSession('/a', project.id, { kind: 'terminal' });
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(false);
    await service.reconcileWithTmux();
    expect(await registry.getSession(lostTerminal.id)).toMatchObject({ status: 'dead', endedBy: 'lost' });

    const conversation = await service.createSession('/b', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(true);
    await service.reconcileWithTmux();
    expect(await registry.getSession(conversation.id)).toMatchObject({ status: 'dead', endedBy: 'exit' });
  });

  it("keeps a terminal session the app closed (its close keeps it on purpose)", async () => {
    const project = await newProject();
    const terminal = await service.createSession('/a', project.id, { kind: 'terminal' });
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.serverRunning).mockResolvedValueOnce(true);
    expect(await service.closeSession(terminal.id)).toMatchObject({ status: 'closed', session: { status: 'dead', endedBy: 'app' } });
    expect((await registry.getSession(terminal.id))?.deletedAt ?? null).toBeNull();
  });

  it("gives the app's delete the reason 'app' and puts it in the trash", async () => {
    const project = await newProject();
    const session = await service.createSession('/a', project.id);
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    await service.removeSession(session.id);
    expect(await registry.getSessionRecord(session.id)).toMatchObject({ endedBy: 'app', deletedAt: expect.any(String) });
  });
});

