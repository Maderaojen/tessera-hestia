import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A create-and-launch's session (sync/draftLaunch.ts): it exists for
// good only once its CLI is confirmed; a first launch cancelled or failed
// discards it outright — tmux, record, number, a project made for it.

vi.mock('../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  sessionPresence: vi.fn(async () => 'present'),
  sessionExists: vi.fn(async () => true),
  listSessionNames: vi.fn(async () => [] as string[]),
  serverRunning: vi.fn(async () => true),
  runCommandLine: vi.fn(async () => {}),
  restartSession: vi.fn(async () => {}),
  sessionLiveness: vi.fn(async () => 'alive'),
  // The launch line's end mark: by default the line ran and returned.
  commandLineEnded: vi.fn(async () => true),
  readScreen: vi.fn(async () => '$ claude\nError: not signed in\n$ '),
}));
vi.mock('../src/runtimes/command-check.js', () => ({ checkCommandAvailable: vi.fn(async () => 'found') }));
vi.mock('../src/launch-profiles/index.js', () => ({
  getLaunchProfileCatalog: async () => ({ profiles: [
    { id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', source: 'native', label: 'Claude', executable: 'claude', args: [] },
  ] }),
}));

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let projects: typeof import('../src/project-store/index.js');
let sessions: typeof import('../src/services/sessions.js');
let transitions: typeof import('../src/services/transitions.js');
let reconciler: typeof import('../src/sync/transitionReconciler.js');
let draft: typeof import('../src/sync/draftLaunch.js');
let tmux: typeof import('../src/multiplexer/index.js');
let commandCheck: typeof import('../src/runtimes/command-check.js');

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-draft-launch-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  projects = await import('../src/project-store/index.js');
  sessions = await import('../src/services/sessions.js');
  transitions = await import('../src/services/transitions.js');
  reconciler = await import('../src/sync/transitionReconciler.js');
  draft = await import('../src/sync/draftLaunch.js');
  tmux = await import('../src/multiplexer/index.js');
  commandCheck = await import('../src/runtimes/command-check.js');
});
afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

async function draftLaunch(options: { createdProject?: boolean; cwd?: string } = {}) {
  const project = await projects.createProject('draft');
  const session = await sessions.createSession(options.cwd ?? '/work/draft', project.id, { draftLaunch: { createdProject: options.createdProject ?? false } });
  const result = await transitions.launch(session.id, { profileId: 'native:claude' });
  expect(result.ok).toBe(true);
  return { project, session: (await registry.getSession(session.id))! };
}

// The poller's verdict on a pane that stayed dead past the startup grace.
async function judgeDead(id: string, launchedAt: string) {
  vi.mocked(tmux.sessionLiveness).mockResolvedValue('dead');
  const start = Date.parse(launchedAt);
  const now = vi.spyOn(Date, 'now');
  now.mockReturnValue(start + 60_000);
  await reconciler.reconcileLaunch((await registry.getSession(id))!);
  now.mockReturnValue(start + 120_000);
  const current = await registry.getSession(id);
  if (current) await reconciler.reconcileLaunch(current);
  now.mockRestore();
}

describe('a create-and-launch', () => {
  it('becomes a session for good once its CLI is confirmed; the project\'s folders stay as they were', async () => {
    const { project, session } = await draftLaunch();
    expect(session.draftLaunch).toEqual({ createdProject: false });
    expect((await projects.getProject(project.id))!.root).toBeNull();
    await reconciler.reconcileLaunch(session);
    const confirmed = await registry.getSession(session.id);
    expect(confirmed).toMatchObject({ status: 'ready', provider: 'claude', draftLaunch: null });
    expect((await projects.getProject(project.id))!.root).toBeNull();
    // A confirmed one is never discarded.
    expect(await draft.discardDraftLaunch(session.id, { reason: 'failed', message: null })).toBe(false);
    expect(await registry.getSession(session.id)).toBeDefined();
  });

  it('cancelled while waiting: the session is dropped outright, its number given back, nothing remembered', async () => {
    const { project, session } = await draftLaunch();
    const result = await transitions.cancelLaunch(session.id);
    expect(result).toMatchObject({ ok: true, status: 204 });
    expect(await registry.getSessionRecord(session.id)).toBeUndefined();
    expect(await registry.listTrashedSessions()).toEqual([]);
    expect(tmux.closeSession).toHaveBeenCalledWith(session.tmuxName);
    expect(tmux.restartSession).not.toHaveBeenCalled();
    const after = (await projects.getProject(project.id))!;
    expect(after.nextSessionNumber).toBe(1);
    expect([after.root, after.links]).toEqual([null, []]);
    expect(draft.discardedDraft(session.id)).toEqual({ reason: 'cancelled', message: null });
  });

  it('judged failed by the poller: discarded with the reason', async () => {
    const { session } = await draftLaunch();
    await judgeDead(session.id, session.launchPending!.providerLaunchedAt);
    expect(await registry.getSessionRecord(session.id)).toBeUndefined();
    expect(draft.discardedDraft(session.id)).toMatchObject({ reason: 'failed', message: expect.any(String) });
  });

  it('says the CLI quit, with the terminal\'s last lines', async () => {
    const { session } = await draftLaunch();
    await judgeDead(session.id, session.launchPending!.providerLaunchedAt);
    const message = draft.discardedDraft(session.id)?.message ?? '';
    expect(message).toContain('CLI 一啟動就結束了');
    expect(message).toContain('Error: not signed in');
  });

  it('on a busy host, a shell still on screen with no sign the line ran is waited on, not discarded', async () => {
    const { session } = await draftLaunch();
    vi.mocked(tmux.commandLineEnded).mockResolvedValue(false);
    await judgeDead(session.id, session.launchPending!.providerLaunchedAt);
    expect(await registry.getSession(session.id)).toMatchObject({ status: 'launching' });
    expect(draft.discardedDraft(session.id)).toBeNull();
    vi.mocked(tmux.commandLineEnded).mockResolvedValue(true);
  });

  it('an ordinary session whose launch fails keeps its record (rolled back, not discarded)', async () => {
    const project = await projects.createProject('plain');
    const session = await sessions.createSession('/work/plain', project.id);
    await transitions.launch(session.id, { profileId: 'native:claude' });
    const pending = (await registry.getSession(session.id))!;
    await judgeDead(session.id, pending.launchPending!.providerLaunchedAt);
    expect(await registry.getSession(session.id)).toMatchObject({ status: 'idle', launchPending: null });
    expect((await projects.getProject(project.id))!.root).toBeNull();
  });

  it('keeps a number reserved since: only the last one handed out is given back', async () => {
    const { project, session } = await draftLaunch();
    const other = await sessions.createSession('/work/other', project.id);
    expect(other.sessionNumber).toBe(2);
    await transitions.cancelLaunch(session.id);
    expect((await projects.getProject(project.id))!.nextSessionNumber).toBe(3);
  });

  it('a project made for it goes with it, unless something came to it meanwhile', async () => {
    const made = await draftLaunch({ createdProject: true });
    await transitions.cancelLaunch(made.session.id);
    expect(await projects.getProject(made.project.id)).toBeUndefined();

    const used = await draftLaunch({ createdProject: true });
    await sessions.createSession('/work/other', used.project.id);
    await transitions.cancelLaunch(used.session.id);
    expect(await projects.getProject(used.project.id)).toMatchObject({ id: used.project.id });
  });

  it('deleted from the list while waiting: dropped, not trashed', async () => {
    const { session } = await draftLaunch();
    expect(await sessions.removeSession(session.id)).toBe(true);
    expect(await registry.getSessionRecord(session.id)).toBeUndefined();
  });

  it('its tmux gone before the CLI was confirmed: discarded by the reconcile', async () => {
    const { session } = await draftLaunch();
    vi.mocked(tmux.listSessionNames).mockResolvedValueOnce([]);
    vi.mocked(tmux.sessionPresence).mockResolvedValueOnce('gone');
    await sessions.reconcileWithTmux();
    expect(await registry.getSessionRecord(session.id)).toBeUndefined();
    expect(draft.discardedDraft(session.id)?.reason).toBe('failed');
  });

  it('a launch refused at once can be discarded by its caller (the create route)', async () => {
    const project = await projects.createProject('refused');
    const session = await sessions.createSession('/work/refused', project.id, { draftLaunch: { createdProject: false } });
    vi.mocked(commandCheck.checkCommandAvailable).mockResolvedValueOnce('missing');
    const result = await transitions.launch(session.id, { profileId: 'native:claude' });
    expect(result).toMatchObject({ ok: false, code: 'launch_cli_not_found' });
    expect(await draft.discardDraftLaunch(session.id, { reason: 'failed', message: 'x' })).toBe(true);
    expect(await registry.getSessionRecord(session.id)).toBeUndefined();
    expect((await projects.getProject(project.id))!.nextSessionNumber).toBe(1);
  });
});
