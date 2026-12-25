import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import { registerTmuxEnv } from '../../src/services/tmux-env.js';
import type { ManagedSession } from '../../src/records/types.js';
import { toPublicManagedSession } from '../../src/session-dto/index.js';
import { useRunAsSource } from '../support/account-sources.js';
import { settingsOf } from '../support/launch-settings.js';

// The session's working directory has to exist: a dead tmux is only
// reopened where its folder still is (recovery_cwd_missing).
const { PROJECT_DIR } = vi.hoisted(() => ({ PROJECT_DIR: process.cwd() }));

// An executable every test host has: /bin/true on Linux, /usr/bin/true on macOS.
const TRUE_BIN = ['/bin/true', '/usr/bin/true'].find((file) => existsSync(file)) ?? '/bin/true';

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  sessionExists: vi.fn(async () => false),
  workingDirectory: vi.fn(async () => PROJECT_DIR),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  readScreen: vi.fn(async () => ''),
  screenSize: vi.fn(async () => null),
  submitText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  runCommandLine: vi.fn(async () => {}),
  sessionLiveness: vi.fn(async () => 'unknown'),
  sessionPresence: vi.fn(async () => 'present'),
  restartSession: vi.fn(async () => {}),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'C-c'],
}));

// Whether a CLI is installed: found unless a test says otherwise.
vi.mock('../../src/runtimes/command-check.js', () => ({
  checkCommandAvailable: vi.fn(async () => 'found'),
}));

vi.mock('../../src/launch-profiles/index.js', () => ({
  getLaunchProfileCatalog: vi.fn(async () => ({
    profiles: [
      ...['claude', 'codex'].map((provider) => ({
        id: `native:${provider}`, provider, label: `${provider} (原生)`, source: 'native', executable: provider, args: [],
      })),
      { id: 'native:agy', provider: 'gemini', runtimeId: 'agy', label: 'Agy', source: 'native', executable: 'agy', args: [] },
    ],
    discoveredAt: '2026-09-23T00:00:00.000Z', problems: [], extraSourcesAvailable: false,
  })),
}));

vi.mock('../../src/registry/index.js', () => ({
  getSession: vi.fn(),
  getConversation: vi.fn(),
  listSessions: vi.fn(),
  listTrashedSessions: vi.fn(async () => []),
  restoreSession: vi.fn(),
  purgeSession: vi.fn(),
  updateSession: vi.fn(),
  updateConversation: vi.fn(),
  beginPendingLaunch: vi.fn(async (_id: string, attempt: ManagedSession['launchPending']) => makeSession({ status: 'launching', launchPending: attempt })),
  claimPendingLaunch: vi.fn(),
  commitConversationLaunch: vi.fn(),
  rollbackPendingLaunch: vi.fn(),
  releaseLaunchAttempt: vi.fn(),
  ownsLaunchAttemptLocally: vi.fn(() => false),
  beginConversationSwitch: vi.fn(async (_id: string, attempt: ManagedSession['clearPending']) => makeSession({ status: 'launching', clearPending: attempt })),
  setPendingExitPhase: vi.fn(),
  failPendingClear: vi.fn(),
  releaseClearAttempt: vi.fn(),
}));

// Which accounts are over their limit comes from account-status/limits.ts on
// disk; never this machine's own.
const accountLimitedUntil = vi.fn(async (..._args: unknown[]): Promise<string | null> => null);
vi.mock('../../src/account-status/limits.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/account-status/limits.js')>()),
  profileLimitedUntil: (...args: unknown[]) => accountLimitedUntil(...args),
}));

vi.mock('../../src/services/sessions.js', () => ({
  createSession: vi.fn(),
  removeSession: vi.fn(),
  reconcileWithTmux: vi.fn(async () => []),
  closeSession: vi.fn(),
  endIfTmuxGone: vi.fn(async () => false),
}));

vi.mock('../../src/sync/draftLaunch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/sync/draftLaunch.js')>()),
  discardDraftLaunch: vi.fn(async () => true),
  discardedDraft: vi.fn(() => null),
}));

vi.mock('../../src/project-store/index.js', () => ({
  resolveOrCreateProjectByName: vi.fn(),
  findActiveProjectByName: vi.fn(),
  createProject: vi.fn(),
  getProject: vi.fn(),
  INBOX_PROJECT_ID: 'inbox',
  listProjects: vi.fn(),
}));

const registry = await import('../../src/registry/index.js');
const sessionService = await import('../../src/services/sessions.js');
const projectStore = await import('../../src/project-store/index.js');
const multiplexer = await import('../../src/multiplexer/index.js');
const launchProfiles = await import('../../src/launch-profiles/index.js');
const commandCheck = await import('../../src/runtimes/command-check.js');
const draftLaunch = await import('../../src/sync/draftLaunch.js');

function makeProject(overrides: Partial<{ id: string; name: string; createdAt: string; deletedAt: string | null }> = {}) {
  return {
    id: 'proj-1',
    name: 'my-project',
    createdAt: '2026-01-01T00:00:00Z',
    deletedAt: null,
    root: null,
    links: [],
    nextSessionNumber: 1,
    ...overrides,
  };
}

function makeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 'sess-1',
    tmuxName: 'hestia-sess-1',
    cwd: PROJECT_DIR,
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

describe('POST /api/sessions/:id/recover (and /recover-claude): continuing an ended session', () => {
  let transcriptRoot: string;
  let transcriptFile: string;

  beforeEach(async () => {
    transcriptRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-resume-route-'));
    const projectDir = path.join(transcriptRoot, 'project');
    await mkdir(projectDir);
    transcriptFile = path.join(projectDir, 'a13782f4-715f-4abc-9233-2207319a1234.jsonl');
    await writeFile(transcriptFile, JSON.stringify({ type: 'file-history-snapshot' }) + '\n');
  });

  afterEach(async () => { await rm(transcriptRoot, { recursive: true, force: true }); });

  function deadClaudeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
    const conversation = {
      id: 'conversation-1', sequence: 1, kind: 'cli' as const, provider: 'claude' as const, runtimeId: 'claude-code' as const,
      launchProfile: { id: 'native:claude', provider: 'claude' as const, source: 'native' as const, home: transcriptRoot, conversationRoot: transcriptRoot, delegate: { kind: 'native' as const, executable: TRUE_BIN } },
      providerSessionId: 'a13782f4-715f-4abc-9233-2207319a1234',
      startedAt: '2026-01-01T00:00:00Z', endedAt: null, startReason: 'launch' as const, endReason: null,
      transcript: { state: 'resolved' as const, identity: 'pinned_id' as const, file: transcriptFile },
      lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null,
      transcriptError: null, turns: [{ index: 1, user: { text: 'hi', at: null }, assistant: { text: 'hello', at: null } }],
    };
    return makeSession({
      provider: 'claude', providerSessionId: conversation.providerSessionId, status: 'dead',
      launchProfile: conversation.launchProfile, activeConversationId: conversation.id,
      conversations: [conversation], ...overrides,
    });
  }

  // The ended session's own conversation, continued the way every
  // conversation is (transitions.continueConversation): claimed as a
  // switch to it, its resume sent by polling once the pane is a shell.
  it('continues the exact conversation in the same tmux using its saved native profile and Claude session id', async () => {
    const old = deadClaudeSession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(old);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(false);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(response.body.status).toBe('launching');
    expect(multiplexer.openSession).toHaveBeenCalledWith(old.tmuxName, old.cwd, {});
    // Reopened on this install's own tmux server, recorded before it opens.
    expect(registry.updateSession).toHaveBeenCalledWith(old.id, { tmuxSocket: 'hestia' });
    expect(vi.mocked(registry.updateSession).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(multiplexer.openSession).mock.invocationCallOrder[0]!);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith(old.id, expect.objectContaining({
      conversationId: 'conversation-1', targetConversationId: 'conversation-1', phase: 'waiting_exit', launchArgv: ['env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', TRUE_BIN, '--resume', old.providerSessionId],
    }));
    // Sent and confirmed by the poller, never here.
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
    expect(registry.releaseClearAttempt).toHaveBeenCalledWith(old.id, expect.any(String));
  });

  it('makes the tmux again with what the first one carried (a delegate\'s HESTIA_DELEGATION_ID)', async () => {
    const old = deadClaudeSession();
    const unregister = registerTmuxEnv(async (id): Promise<Record<string, string>> => (id === old.id ? { HESTIA_DELEGATION_ID: 'ab12cd34' } : {}));
    try {
      vi.mocked(registry.getSession).mockResolvedValue(old);
      vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(false);
      const response = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);
      expect(response.status).toBe(202);
      expect(multiplexer.openSession).toHaveBeenCalledWith(old.tmuxName, old.cwd, { HESTIA_DELEGATION_ID: 'ab12cd34' });
    } finally {
      unregister();
    }
  });

  it('serves the same continue on the runtime-neutral /recover path', async () => {
    const old = deadClaudeSession();
    vi.mocked(registry.getSession).mockResolvedValue(old);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith(old.id, expect.objectContaining({ launchArgv: ['env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', TRUE_BIN, '--resume', old.providerSessionId] }));
  });

  // The user's bug (2026-12-13): the record said ended, but its same-name
  // tmux still ran the CLI. The sidebar's 繼續 refused (recovery_tmux_conflict)
  // where the chat's 繼續 asked to end it: both now ask, the same way.
  it.each(['alive', 'unknown'] as const)('asks before ending what still runs (%s) in the ended session\'s same-name tmux, the same from /recover and from the conversation', async (liveness) => {
    const old = deadClaudeSession();
    vi.mocked(registry.getSession).mockResolvedValue(old);
    vi.mocked(multiplexer.sessionExists).mockResolvedValue(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValue(liveness);

    const recovered = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);
    const viaRecover = vi.mocked(registry.beginConversationSwitch).mock.calls.at(-1)?.[1];
    const resumed = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);
    const viaResume = vi.mocked(registry.beginConversationSwitch).mock.calls.at(-1)?.[1];

    for (const response of [recovered, resumed]) {
      expect(response.status).toBe(202);
      expect(response.body.code).toBeUndefined();
    }
    expect(registry.beginConversationSwitch).toHaveBeenCalledTimes(2);
    // The same claim but for its own attempt id and times.
    const claimOf = (claim: typeof viaRecover) => ({ ...claim, attemptId: null, startedAt: null, exitRequestedAt: null });
    const recoverClaim = claimOf(viaRecover);
    expect(recoverClaim).toEqual(claimOf(viaResume));
    expect(recoverClaim).toMatchObject({ targetConversationId: 'conversation-1', phase: 'awaiting_force' });
    // Nothing is typed into a CLI the record no longer knows the state of.
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
    expect(multiplexer.openSession).not.toHaveBeenCalled();
  });

  it('asks first when the existing tmux\'s working directory is not the saved cwd', async () => {
    const old = deadClaudeSession();
    vi.mocked(registry.getSession).mockResolvedValue(old);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('dead');
    vi.mocked(multiplexer.workingDirectory).mockResolvedValueOnce('/other/project');

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith(old.id, expect.objectContaining({ phase: 'awaiting_force' }));
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('refuses a dead session whose conversation cannot be found to resume, before touching tmux', async () => {
    const old = deadClaudeSession();
    const codexProfile = { ...old.launchProfile!, id: 'native:codex', provider: 'codex' as const, runtimeId: 'codex-cli' as const };
    vi.mocked(registry.getSession).mockResolvedValue({
      ...old, provider: 'codex', runtimeId: 'codex-cli', launchProfile: codexProfile,
      conversations: [{ ...old.conversations![0]!, provider: 'codex', runtimeId: 'codex-cli', launchProfile: codexProfile }],
    });

    const response = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(multiplexer.sessionExists).not.toHaveBeenCalled();
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('refuses when the saved absolute executable is gone, even behind the launch env', async () => {
    const old = deadClaudeSession();
    const profile = { ...old.launchProfile!, delegate: { kind: 'native' as const, executable: '/nonexistent/claude' } };
    old.launchProfile = profile;
    old.conversations![0]!.launchProfile = profile;
    vi.mocked(registry.getSession).mockResolvedValue(old);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('lets the target tmux shell resolve a saved bare executable instead of checking the API service PATH', async () => {
    const old = deadClaudeSession();
    const profile = {
      ...old.launchProfile!,
      delegate: { kind: 'native' as const, executable: 'claude' },
    };
    old.launchProfile = profile;
    old.conversations![0]!.launchProfile = profile;
    vi.mocked(registry.getSession).mockResolvedValue(old);
    const originalPath = process.env.PATH;
    process.env.PATH = '';
    try {
      const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

      expect(response.status).toBe(202);
      expect(registry.beginConversationSwitch).toHaveBeenCalledWith(old.id, expect.objectContaining({
        launchArgv: ['env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', 'claude', '--resume', old.providerSessionId],
      }));
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });

  it('reuses the saved Janus profile wrapper and profile name', async () => {
    const old = deadClaudeSession();
    const janusProfile = {
      id: 'janus:claude-work', provider: 'claude' as const, source: 'janus' as const,
      profileName: 'claude-work', home: transcriptRoot, conversationRoot: transcriptRoot,
      delegate: { kind: 'janus' as const, executable: TRUE_BIN },
    };
    old.launchProfile = janusProfile;
    old.conversations![0]!.launchProfile = janusProfile;
    vi.mocked(registry.getSession).mockResolvedValue(old);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith(old.id, expect.objectContaining({ launchArgv: [
      'env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', TRUE_BIN, 'run', 'claude-work', '--resume', old.providerSessionId,
    ] }));
  });

  it('does not create a tmux or fall back to a fresh Claude session when the native transcript is unavailable', async () => {
    const old = deadClaudeSession({ conversations: deadClaudeSession().conversations?.map((item) => ({ ...item, transcript: { state: 'not_found', identity: null, file: null } })) });
    vi.mocked(registry.getSession).mockResolvedValue(old);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(multiplexer.openSession).not.toHaveBeenCalled();
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('refuses with recovery_cwd_missing when the working directory and its tmux are gone, opening nothing', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(deadClaudeSession({ cwd: path.join(transcriptRoot, 'moved-away') }));

    const response = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('recovery_cwd_missing');
    // The folder that is gone, for the app to offer 指出新位置 (folder-move relink).
    expect(response.body.params).toEqual({ cwd: path.join(transcriptRoot, 'moved-away'), folder: path.join(transcriptRoot, 'moved-away') });
    expect(multiplexer.openSession).not.toHaveBeenCalled();
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('names the project\'s folder to point at when the whole project folder is gone, not only the session\'s subfolder', async () => {
    const project = path.join(transcriptRoot, 'renamed-project');
    vi.mocked(projectStore.getProject).mockResolvedValueOnce({ id: 'proj-1', name: 'p', createdAt: '', deletedAt: null, root: project, links: [], nextSessionNumber: 1 });
    vi.mocked(registry.getSession).mockResolvedValue(deadClaudeSession({ cwd: path.join(project, 'api') }));

    const response = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(response.body.params).toEqual({ cwd: path.join(project, 'api'), folder: project });
  });

  it('follows a transcript the CLI moved, by its session id, and records the new path before claiming', async () => {
    const old = deadClaudeSession();
    const movedDir = path.join(transcriptRoot, 'worktree-project');
    await mkdir(movedDir);
    const moved = path.join(movedDir, path.basename(transcriptFile));
    await rm(transcriptFile);
    await writeFile(moved, JSON.stringify({ type: 'file-history-snapshot' }) + '\n');
    vi.mocked(registry.getSession).mockResolvedValue(old);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.updateConversation).toHaveBeenCalledTimes(1);
    expect(registry.updateConversation).toHaveBeenCalledWith('sess-1', 'conversation-1', {
      transcript: { state: 'resolved', identity: 'pinned_id', file: moved },
    });
    expect(vi.mocked(registry.updateConversation).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(registry.beginConversationSwitch).mock.invocationCallOrder[0]!);
  });

  it('refuses caller-supplied provider session or profile values', async () => {
    const response = await request(createApp())
      .post('/api/sessions/sess-1/recover-claude').set('Authorization', auth)
      .send({ providerSessionId: 'attacker-id', profile: '/tmp/other-profile' });

    expect(response.status).toBe(400);
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('refuses a record whose session and conversation name different CLIs (recovery_record_incomplete)', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(deadClaudeSession({ provider: 'codex' }));

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('recovery_record_incomplete');
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('rejects an unsafe or mismatched provider session id before any tmux side effect', async () => {
    const old = deadClaudeSession({ providerSessionId: '--help' });
    old.conversations![0]!.providerSessionId = '--help';
    vi.mocked(registry.getSession).mockResolvedValue(old);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(multiplexer.sessionExists).not.toHaveBeenCalled();
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });
});

describe('POST /api/sessions', () => {
  it('400s on a missing cwd', async () => {
    const app = createApp();
    const res = await request(app).post('/api/sessions').set('Authorization', auth).send({ projectName: 'x' });
    expect(res.status).toBe(400);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('400s on a folder that is no absolute path, as an address encoded twice made one', async () => {
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth).send({ cwd: '%252FUsers%252Fjen', projectId: 'proj-9' });
    expect(res.status).toBe(400);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('400s on a missing projectName', async () => {
    const app = createApp();
    const res = await request(app).post('/api/sessions').set('Authorization', auth).send({ cwd: PROJECT_DIR });
    expect(res.status).toBe(400);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('opens a session straight into an existing project by id', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject({ id: 'proj-9' }));
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(makeSession());
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth).send({ cwd: '/work', projectId: 'proj-9' });
    expect(res.status).toBe(201);
    expect(sessionService.createSession).toHaveBeenCalledWith('/work', 'proj-9');
    expect(projectStore.resolveOrCreateProjectByName).not.toHaveBeenCalled();
  });

  it('404s for an unknown project id, making nothing', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(undefined);
    const unknown = await request(createApp()).post('/api/sessions').set('Authorization', auth).send({ cwd: '/work', projectId: 'gone' });
    expect(unknown.status).toBe(404);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('opens a session in no project (the inbox, session_inbox): no project is made or joined', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject({ id: 'inbox', name: 'inbox' }));
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(makeSession({ projectId: 'inbox' }));
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth).send({ cwd: '/Downloads', projectId: 'inbox', terminal: true });
    expect(res.status).toBe(201);
    expect(sessionService.createSession).toHaveBeenCalledWith('/Downloads', 'inbox', { kind: 'terminal' });
    expect(projectStore.resolveOrCreateProjectByName).not.toHaveBeenCalled();
    expect(projectStore.createProject).not.toHaveBeenCalled();
  });

  it('creates a session and returns 201 with the session shape', async () => {
    const session = makeSession();
    vi.mocked(projectStore.resolveOrCreateProjectByName).mockResolvedValueOnce(makeProject());
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions')
      .set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectName: 'my-project' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual(toPublicManagedSession(session));
    expect(projectStore.resolveOrCreateProjectByName).toHaveBeenCalledWith('my-project');
    expect(sessionService.createSession).toHaveBeenCalledWith(PROJECT_DIR, 'proj-1');
  });

  it('makes a terminal session for 只開終端機 (terminal: true), its kind in the DTO', async () => {
    const session = makeSession({ provider: null, status: 'idle', sessionKind: 'terminal', terminalCommand: 'zsh' });
    vi.mocked(projectStore.resolveOrCreateProjectByName).mockResolvedValueOnce(makeProject());
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(session);
    const res = await request(createApp()).post('/api/sessions?shape=v1').set('Authorization', auth).send({ cwd: PROJECT_DIR, projectName: 'my-project', terminal: true });
    expect(res.status).toBe(201);
    expect(sessionService.createSession).toHaveBeenCalledWith(PROJECT_DIR, 'proj-1', { kind: 'terminal' });
    expect(res.body).toMatchObject({ kind: 'terminal', terminal: { command: 'zsh', secret: false } });
  });

  it('refuses a terminal session with a launch, making nothing', async () => {
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectName: 'my-project', terminal: true, launch: { profileId: 'native:claude' } });
    expect(res.status).toBe(400);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('says a session made without terminal is a conversation session', async () => {
    vi.mocked(projectStore.resolveOrCreateProjectByName).mockResolvedValueOnce(makeProject());
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(makeSession());
    const res = await request(createApp()).post('/api/sessions?shape=v1').set('Authorization', auth).send({ cwd: PROJECT_DIR, projectName: 'my-project' });
    expect(res.body).toMatchObject({ kind: 'conversation', terminal: null });
  });

  it('joins an existing project by name (case/whitespace variations) without creating a second project', async () => {
    vi.mocked(projectStore.resolveOrCreateProjectByName).mockResolvedValueOnce(makeProject({ id: 'proj-existing' }));
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(makeSession({ projectId: 'proj-existing' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions')
      .set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectName: '  My-Project  ' });
    expect(res.status).toBe(201);
    expect(res.body.projectId).toBe('proj-existing');
    // zod's z.string().trim() trims before the handler ever sees it.
    expect(projectStore.resolveOrCreateProjectByName).toHaveBeenCalledWith('My-Project');
  });

  it('creates a new project when the name is brand new', async () => {
    vi.mocked(projectStore.resolveOrCreateProjectByName).mockResolvedValueOnce(makeProject({ id: 'proj-new', name: 'Brand New' }));
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(makeSession({ projectId: 'proj-new' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions')
      .set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectName: 'Brand New' });
    expect(res.status).toBe(201);
    expect(res.body.projectId).toBe('proj-new');
  });
});

describe('POST /api/sessions with launch (session_create_launch)', () => {
  const draft = (overrides: Partial<ManagedSession> = {}) => makeSession({ draftLaunch: { createdProject: false }, ...overrides });

  it('opens the tmux as a draft and starts its CLI in it, answering 201 with the waiting session', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject({ id: 'proj-9' }));
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(draft({ projectId: 'proj-9' }));
    vi.mocked(registry.getSession).mockResolvedValue(draft({ projectId: 'proj-9' }));
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectId: 'proj-9', launch: { profileId: 'native:claude', name: '修登入頁' } });
    expect(res.status).toBe(201);
    expect(sessionService.createSession).toHaveBeenCalledWith(PROJECT_DIR, 'proj-9', { draftLaunch: { createdProject: false } });
    expect(registry.beginPendingLaunch).toHaveBeenCalledWith('sess-1', expect.objectContaining({ provider: 'claude', name: '修登入頁' }));
    expect(multiplexer.runCommandLine).toHaveBeenCalledTimes(1);
    expect(draftLaunch.discardDraftLaunch).not.toHaveBeenCalled();
  });

  it('a project by a new name is made for the draft (and goes with it if discarded)', async () => {
    vi.mocked(projectStore.findActiveProjectByName).mockResolvedValueOnce(undefined);
    vi.mocked(projectStore.createProject).mockResolvedValueOnce(makeProject({ id: 'proj-new' }) as never);
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(draft({ projectId: 'proj-new' }));
    vi.mocked(registry.getSession).mockResolvedValue(draft({ projectId: 'proj-new' }));
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectName: 'Brand New', launch: { profileId: 'native:claude' } });
    expect(res.status).toBe(201);
    expect(projectStore.resolveOrCreateProjectByName).not.toHaveBeenCalled();
    expect(sessionService.createSession).toHaveBeenCalledWith(PROJECT_DIR, 'proj-new', { draftLaunch: { createdProject: true } });
  });

  it('a launch refused at once discards the session again and answers with the refusal', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject());
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(draft());
    vi.mocked(registry.getSession).mockResolvedValue(draft());
    vi.mocked(commandCheck.checkCommandAvailable).mockResolvedValueOnce('missing');
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectId: 'proj-1', launch: { profileId: 'native:agy' } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'launch_cli_not_found', params: { command: 'agy' } });
    expect(draftLaunch.discardDraftLaunch).toHaveBeenCalledWith('sess-1', { reason: 'failed', message: expect.any(String) });
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('a launch whose keys may have reached the pane still answers with the waiting session', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject());
    vi.mocked(sessionService.createSession).mockResolvedValueOnce(draft());
    vi.mocked(registry.getSession).mockResolvedValue(draft({ status: 'launching' }));
    vi.mocked(multiplexer.runCommandLine).mockRejectedValueOnce(new Error('tmux hiccup'));
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectId: 'proj-1', launch: { profileId: 'native:claude' } });
    expect(res.status).toBe(201);
    expect(draftLaunch.discardDraftLaunch).not.toHaveBeenCalled();
  });

  it('takes a permission mode only with the login, before anything is made', async () => {
    const { __setLocalToolTokenForTests, LOCAL_TOOL_HEADER } = await import('../../src/auth/index.js');
    __setLocalToolTokenForTests('local-tool-token');
    try {
      const refused = await request(createApp()).post('/api/sessions').set(LOCAL_TOOL_HEADER, 'local-tool-token')
        .send({ cwd: PROJECT_DIR, projectId: 'proj-1', launch: { profileId: 'native:claude', permissionMode: 'yolo' } });
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('login_required');
      expect(sessionService.createSession).not.toHaveBeenCalled();
    } finally {
      __setLocalToolTokenForTests(null);
    }
  });

  it('400s on a malformed launch, making nothing', async () => {
    const res = await request(createApp()).post('/api/sessions').set('Authorization', auth)
      .send({ cwd: PROJECT_DIR, projectId: 'proj-1', launch: { profileId: '' } });
    expect(res.status).toBe(400);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('GET of a session discarded a moment ago: 404 launch_discarded, saying why', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    vi.mocked(draftLaunch.discardedDraft).mockReturnValueOnce({ reason: 'failed', message: 'CLI exited' });
    const res = await request(createApp()).get('/api/sessions/sess-1').set('Authorization', auth);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'launch_discarded', params: { reason: 'failed', message: 'CLI exited' } });
  });
});

describe('GET /api/sessions/:id/conversations/:conversationId', () => {
  it('returns only the conversation owned by the requested tmux session', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(registry.getConversation).mockResolvedValueOnce({
      id: 'conversation-1', sequence: 1, kind: 'cli', provider: 'codex', launchProfile: {
        id: 'janus:codex', provider: 'codex', source: 'janus', profileName: 'work', home: '/profile-only/home',
        conversationRoot: '/profile-only/sessions', delegate: { kind: 'janus', executable: '/profile-only/bin/janus' },
      }, providerSessionId: null, startedAt: '2026-01-01T00:00:00Z', endedAt: null, startReason: 'launch', endReason: null,
      transcript: { state: 'resolved', file: '/profile-only/sessions/rollout.jsonl', identity: 'verified_metadata' },
      lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null,
      transcriptError: null, turns: [],
    });

    const response = await request(createApp()).get('/api/sessions/sess-1/conversations/conversation-1').set('Authorization', auth);

    expect(response.status).toBe(200);
    expect(response.body.id).toBe('conversation-1');
    expect(response.body.transcript).toEqual({ state: 'resolved', identity: 'verified_metadata' });
    expect(JSON.stringify(response.body)).not.toContain('/profile-only');
    expect(registry.getConversation).toHaveBeenCalledWith('sess-1', 'conversation-1');
  });

  it('adds each turn\'s process read from its transcript, without exposing the transcript', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-route-process-'));
    try {
      const file = path.join(dir, 'transcript.jsonl');
      const records = [
        { type: 'user', timestamp: '2026-10-12T00:00:00.000Z', origin: { kind: 'human' }, message: { role: 'user', content: '問' } },
        { type: 'assistant', timestamp: '2026-10-12T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '先查。' }] } },
        { type: 'assistant', timestamp: '2026-10-12T00:00:02.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] } },
        { type: 'user', timestamp: '2026-10-12T00:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'a' }] } },
        { type: 'assistant', timestamp: '2026-10-12T00:00:04.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '答。' }] } },
      ];
      await writeFile(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
      vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
      vi.mocked(registry.getConversation).mockResolvedValueOnce({
        id: 'conversation-1', sequence: 1, kind: 'cli', provider: 'claude', launchProfile: null,
        providerSessionId: null, startedAt: '2026-10-12T00:00:00Z', endedAt: null, startReason: 'launch', endReason: null,
        transcript: { state: 'resolved', file, identity: 'pinned_id' },
        lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null,
        transcriptError: null,
        turns: [{ index: 1, user: { text: '問', at: '2026-10-12T00:00:00.000Z' }, assistant: { text: '先查。\n\n答。', at: '2026-10-12T00:00:01.000Z' } }],
      });

      const response = await request(createApp()).get('/api/sessions/sess-1/conversations/conversation-1').set('Authorization', auth);

      expect(response.status).toBe(200);
      expect(response.body.turns[0].assistant.text).toBe('先查。\n\n答。');
      expect(response.body.turns[0].process).toMatchObject({
        status: 'available', open: false,
        parts: [{ kind: 'progress', text: '先查。' }, { kind: 'reply', text: '答。' }],
        counts: { run: 1 },
      });
      expect(JSON.stringify(response.body)).not.toContain(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns 404 rather than exposing a conversation that is not owned by this tmux', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(registry.getConversation).mockResolvedValueOnce(undefined);

    const response = await request(createApp()).get('/api/sessions/sess-1/conversations/other-tmux-conversation').set('Authorization', auth);

    expect(response.status).toBe(404);
  });
});

describe('GET /api/sessions', () => {
  it('reconciles then returns the session list', async () => {
    const sessions = [makeSession(), makeSession({ id: 'sess-2' })];
    vi.mocked(registry.listSessions).mockResolvedValueOnce(sessions);
    const app = createApp();
    const res = await request(app).get('/api/sessions').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(sessions.map(toPublicManagedSession));
    expect(sessionService.reconcileWithTmux).toHaveBeenCalled();
  });
});

describe('GET /api/sessions/:id', () => {
  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).get('/api/sessions/nope').set('Authorization', auth);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 'not_found', message: 'not found', error: 'not found' });
  });

  it('returns the session when found', async () => {
    const session = makeSession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    const app = createApp();
    const res = await request(app).get('/api/sessions/sess-1').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(toPublicManagedSession(session));
  });
});

describe('session event log', () => {
  const events = async () => {
    const { SESSION_EVENTS_PATH } = await import('../../src/config.js');
    const text = await import('node:fs/promises').then((fs) => fs.readFile(SESSION_EVENTS_PATH, 'utf8')).catch(() => '');
    return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  // Every route test before this one logged its own events too.
  beforeEach(async () => {
    const { SESSION_EVENTS_PATH } = await import('../../src/config.js');
    await rm(SESSION_EVENTS_PATH, { force: true });
  });

  it('records who closed a session and how it went', async () => {
    vi.mocked(sessionService.closeSession).mockResolvedValueOnce({ status: 'exit_unverified' });
    await request(createApp()).post('/api/sessions/sess-1/close').set('Authorization', auth).send({});
    vi.mocked(sessionService.closeSession).mockResolvedValueOnce({ status: 'closed', session: makeSession({ status: 'dead' }) });
    await request(createApp()).post('/api/sessions/sess-1/close').set('Authorization', auth).send({ force: true });
    expect(await events()).toEqual([
      expect.objectContaining({ sessionId: 'sess-1', action: 'close', result: 'exit_unverified', source: 'app' }),
      expect.objectContaining({ sessionId: 'sess-1', action: 'close_force', result: 'closed', source: 'app' }),
    ]);
  });

  it('tells the hestia command on this machine from the app', async () => {
    const { __setLocalToolTokenForTests, LOCAL_TOOL_HEADER } = await import('../../src/auth/index.js');
    __setLocalToolTokenForTests('local-tool-token');
    try {
      vi.mocked(sessionService.removeSession).mockResolvedValueOnce(true);
      await request(createApp()).delete('/api/sessions/sess-1').set(LOCAL_TOOL_HEADER, 'local-tool-token');
      expect((await events()).at(-1)).toMatchObject({ action: 'delete', result: 'ok', source: 'cli' });
      expect((await events()).at(-1)).not.toHaveProperty('actor');
    } finally {
      __setLocalToolTokenForTests(null);
    }
  });

  it('records nothing for deleting a session that was not there', async () => {
    vi.mocked(sessionService.removeSession).mockResolvedValueOnce(false);
    await request(createApp()).delete('/api/sessions/nope').set('Authorization', auth);
    expect(await events()).toEqual([]);
  });

  it('records a cancelled launch', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    await request(createApp()).post('/api/sessions/sess-1/launch/cancel').set('Authorization', auth).send({});
    expect((await events()).at(-1)).toMatchObject({ sessionId: 'sess-1', action: 'launch_cancel', result: 'no_launch_to_cancel', source: 'app' });
  });

  it("records a launch's refusal by its code", async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:claude' });
    expect((await events()).at(-1)).toMatchObject({ action: 'launch', result: 'session_dead', detail: { profileId: 'native:claude' } });
  });

  it('takes a permission mode only with the login, and records the mode a launch started in (ADR 0027)', async () => {
    const { __setLocalToolTokenForTests, LOCAL_TOOL_HEADER } = await import('../../src/auth/index.js');
    __setLocalToolTokenForTests('local-tool-token');
    try {
      const refused = await request(createApp()).post('/api/sessions/sess-1/launch').set(LOCAL_TOOL_HEADER, 'local-tool-token')
        .send({ profileId: 'native:claude', permissionMode: 'yolo' });
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('login_required');
      expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
    } finally {
      __setLocalToolTokenForTests(null);
    }
    vi.mocked(registry.getSession).mockResolvedValue(makeSession());
    vi.mocked(registry.beginPendingLaunch).mockResolvedValueOnce(makeSession({ status: 'launching' }));
    const res = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth)
      .send({ profileId: 'native:claude', permissionMode: 'yolo' });
    expect(res.status).toBe(202);
    expect(vi.mocked(multiplexer.runCommandLine).mock.calls[0]![1]).toContain('bypassPermissions');
    expect(vi.mocked(registry.beginPendingLaunch).mock.calls[0]![1].launchProfile.permissionMode).toBe('yolo');
    expect((await events()).at(-1)).toMatchObject({ action: 'launch', result: 'ok', detail: { profileId: 'native:claude', permissionMode: 'yolo' } });
  });

  it('starts a saved Codex auto as cli_default where Codex\'s sandbox can\'t start, and records the fallback', async () => {
    const { permissionModeStore } = await import('../../src/permission-modes/service.js');
    const { __setCodexSandboxForTests } = await import('../../src/runtimes/codex-sandbox-state.js');
    __setCodexSandboxForTests(false);
    await permissionModeStore.save({ version: 1, defaults: { 'codex-cli': 'auto' }, sessions: {} });
    try {
      vi.mocked(registry.getSession).mockResolvedValue(makeSession());
      vi.mocked(registry.beginPendingLaunch).mockResolvedValueOnce(makeSession({ status: 'launching' }));
      const res = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex' });
      expect(res.status).toBe(202);
      expect(vi.mocked(multiplexer.runCommandLine).mock.calls[0]![1]).not.toContain('--approve-for-me');
      expect((await events()).at(-1)).toMatchObject({ action: 'launch', result: 'ok', detail: { permissionMode: 'cli_default', permissionFallbackFrom: 'auto' } });
      const refused = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex', permissionMode: 'auto' });
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('permission_mode_unavailable');
    } finally {
      await permissionModeStore.save({ version: 1, defaults: {}, sessions: {} });
      __setCodexSandboxForTests(null);
    }
  });
});

describe('DELETE /api/sessions/:id', () => {
  it('204s and calls removeSession (which moves it to the trash)', async () => {
    vi.mocked(sessionService.removeSession).mockResolvedValueOnce(true);
    const app = createApp();
    const res = await request(app).delete('/api/sessions/sess-1').set('Authorization', auth);
    expect(res.status).toBe(204);
    expect(sessionService.removeSession).toHaveBeenCalledWith('sess-1');
  });
});

describe('the trash', () => {
  const trashed = (id: string, projectId: string, deletedAt: string, extra: Partial<ManagedSession> = {}) => makeSession({
    id, tmuxName: `hestia-${id}`, projectId, deletedAt, status: 'dead', ...extra,
  });

  it('lists one project\'s trashed sessions, newest deletion first, without private fields', async () => {
    const profile = { id: 'native:claude', provider: 'claude' as const, source: 'native' as const, home: '/profile-only/home', conversationRoot: '/profile-only/root', delegate: { kind: 'native' as const, executable: '/profile-only/claude' } };
    vi.mocked(registry.listTrashedSessions).mockResolvedValueOnce([
      trashed('a', 'proj-1', '2026-10-01T00:00:00Z'),
      trashed('b', 'proj-2', '2026-10-03T00:00:00Z'),
      trashed('c', 'proj-1', '2026-10-02T00:00:00Z', {
        provider: null, launchProfile: profile, activeConversationId: null,
        conversations: [{
          id: 'conv', sequence: 1, kind: 'cli', provider: 'claude', runtimeId: 'claude-code', launchProfile: profile, providerSessionId: 'p',
          startedAt: 't', endedAt: 't', startReason: 'launch', endReason: 'cli_exit',
          transcript: { state: 'resolved', identity: 'pinned_id', file: '/profile-only/root/x/p.jsonl' },
          lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null,
          turns: [{ index: 0, user: { text: 'question', at: '2026-01-01T00:00:00Z' }, assistant: { text: 'answer', at: '2026-01-01T00:01:00Z' } }],
        }],
      }),
    ]);

    const res = await request(createApp()).get('/api/sessions/trash?projectId=proj-1').set('Authorization', auth);

    expect(res.status).toBe(200);
    expect(res.body.sessions.map((s: { id: string }) => s.id)).toEqual(['c', 'a']);
    expect(res.body.sessions[0]).toMatchObject({ deletedAt: '2026-10-02T00:00:00Z', lastMessage: { role: 'assistant', text: 'answer', at: '2026-01-01T00:01:00Z' } });
    expect(res.body.sessions[1].lastMessage).toBeNull();
    // A marker no real path has: the session's cwd is this checkout, under /private/var on a fleet runner (2026-11-20).
    expect(JSON.stringify(res.body)).not.toContain('/profile-only');
    expect(registry.getSession).not.toHaveBeenCalled();
  });

  it('lists every project\'s trash without a projectId, including a project that is gone', async () => {
    vi.mocked(registry.listTrashedSessions).mockResolvedValueOnce([
      trashed('a', 'proj-1', '2026-10-01T00:00:00Z'),
      trashed('b', 'deleted-project', '2026-10-03T00:00:00Z'),
    ]);
    const res = await request(createApp()).get('/api/sessions/trash').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.sessions.map((s: { id: string; projectId: string }) => [s.id, s.projectId])).toEqual([['b', 'deleted-project'], ['a', 'proj-1']]);
  });

  it('400s on an empty projectId', async () => {
    const res = await request(createApp()).get('/api/sessions/trash?projectId=').set('Authorization', auth);
    expect(res.status).toBe(400);
  });

  it('restores a trashed session as the public session', async () => {
    const session = makeSession({ status: 'dead', deletedAt: null });
    vi.mocked(registry.restoreSession).mockResolvedValueOnce(session);
    const res = await request(createApp()).post('/api/sessions/sess-1/restore').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(toPublicManagedSession(session));
    expect(res.body).not.toHaveProperty('deletedAt');
    expect(multiplexer.openSession).not.toHaveBeenCalled();
  });

  it('answers 404 for what isn\'t there; restoring one out of the trash already is made already, purging it 409 session_not_trashed', async () => {
    vi.mocked(registry.restoreSession).mockResolvedValueOnce(undefined);
    expect((await request(createApp()).post('/api/sessions/x/restore').set('Authorization', auth)).status).toBe(404);
    // Out of the trash already (ADR 0123): the session as it is.
    vi.mocked(registry.restoreSession).mockResolvedValueOnce(null);
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ id: 'sess-1', status: 'dead' }));
    const restore = await request(createApp()).post('/api/sessions/sess-1/restore').set('Authorization', auth);
    expect(restore.status).toBe(200);
    expect(restore.body).toMatchObject({ id: 'sess-1' });
    vi.mocked(registry.purgeSession).mockResolvedValueOnce(undefined);
    expect((await request(createApp()).post('/api/sessions/x/purge').set('Authorization', auth)).status).toBe(404);
    vi.mocked(registry.purgeSession).mockResolvedValueOnce(null);
    const purge = await request(createApp()).post('/api/sessions/sess-1/purge').set('Authorization', auth);
    expect(purge.status).toBe(409);
    expect(purge.body.code).toBe('session_not_trashed');
  });

  it('purges a trashed session with 204', async () => {
    vi.mocked(registry.purgeSession).mockResolvedValueOnce(makeSession({ deletedAt: '2026-10-01T00:00:00Z' }));
    const res = await request(createApp()).post('/api/sessions/sess-1/purge').set('Authorization', auth);
    expect(res.status).toBe(204);
    expect(registry.purgeSession).toHaveBeenCalledWith('sess-1');
  });
});

describe('POST /api/sessions/:id/launch', () => {
  it('400s on an invalid provider', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/launch')
      .set('Authorization', auth)
      .send({ profileId: 'native:not-a-real-provider' });
    expect(res.status).toBe(400);
  });

  it('404s when the session does not exist', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/nope/launch')
      .set('Authorization', auth)
      .send({ profileId: 'native:claude' });
    expect(res.status).toBe(404);
  });

  it('409s terminal_session_no_cli for a terminal session, sending nothing: its kind does not change', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ provider: null, status: 'idle', sessionKind: 'terminal' }));
    const res = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:claude' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('terminal_session_no_cli');
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
    expect(registry.beginPendingLaunch).not.toHaveBeenCalled();
  });

  it('409s when the session is dead', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'dead' }));
    const app = createApp();
    const res = await request(app)
      .post('/api/sessions/sess-1/launch')
      .set('Authorization', auth)
      .send({ profileId: 'native:claude' });
    expect(res.status).toBe(409);
  });

  it('409s, sending nothing, when the tmux is gone though the record says otherwise', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'idle' }));
    vi.mocked(sessionService.endIfTmuxGone).mockResolvedValueOnce(true);
    const res = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:claude' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('session_dead');
    expect(registry.beginPendingLaunch).not.toHaveBeenCalled();
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('does not launch a second provider while this tmux already has an active provider', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ provider: 'claude', activeConversationId: 'active' }));

    const response = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex' });

    expect(response.status).toBe(409);
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
    expect(registry.commitConversationLaunch).not.toHaveBeenCalled();
  });

  it('sends only one command when concurrent launch requests race for the same tmux', async () => {
    const session = makeSession();
    vi.mocked(registry.getSession).mockResolvedValue(session);
    vi.mocked(registry.beginPendingLaunch)
      .mockResolvedValueOnce(makeSession({ status: 'launching' }))
      .mockResolvedValueOnce(null);

    const app = createApp();
    const launch = () => request(app).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:claude' });
    const responses = await Promise.all([launch(), launch()]);

    expect(responses.map((response) => response.status).sort()).toEqual([202, 409]);
    expect(multiplexer.runCommandLine).toHaveBeenCalledTimes(1);
    expect(registry.beginPendingLaunch).toHaveBeenCalledTimes(2);
  });

  it('claims, dispatches once and leaves startup confirmation to the poller', async () => {
    const session = makeSession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);

    const res = await request(createApp())
      .post('/api/sessions/sess-1/launch')
      .set('Authorization', auth)
      .send({ profileId: 'native:claude' });

    expect(res.status).toBe(202);
    expect(res.body.status).toBe('launching');
    expect(registry.beginPendingLaunch).toHaveBeenCalledWith(session.id, expect.objectContaining({ provider: 'claude', previousStatus: 'idle' }));
    expect(multiplexer.runCommandLine).toHaveBeenCalledTimes(1);
    expect(multiplexer.runCommandLine).toHaveBeenCalledWith(session.tmuxName, expect.arrayContaining(['claude', '--session-id']));
    // The request never judges startup: no liveness verdict.
    expect(multiplexer.sessionLiveness).not.toHaveBeenCalled();
    expect(registry.commitConversationLaunch).not.toHaveBeenCalled();
    expect(registry.rollbackPendingLaunch).not.toHaveBeenCalled();
    // Ownership is released only after dispatch, keyed by the claim.
    const claim = vi.mocked(registry.beginPendingLaunch).mock.calls[0]![1]!;
    expect(registry.releaseLaunchAttempt).toHaveBeenCalledWith(session.id, claim.providerLaunchedAt);
    expect(vi.mocked(registry.releaseLaunchAttempt).mock.invocationCallOrder[0])
      .toBeGreaterThan(vi.mocked(multiplexer.runCommandLine).mock.invocationCallOrder[0]!);
  });

  it('launches native Codex with its own CODEX_HOME and records its transcript context', async () => {
    const session = makeSession();
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);

    const response = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex' });

    expect(response.status).toBe(202);
    expect(multiplexer.runCommandLine).toHaveBeenCalledWith(session.tmuxName, [
      'env', 'HEAVY_RUN_SESSION=codex-cli:sess-1', expect.stringMatching(/^CODEX_HOME=/), 'codex', '-c', 'check_for_update_on_startup=false', '--no-daemon',
    ]);
    expect(vi.mocked(registry.beginPendingLaunch).mock.calls[0]![1]!.launchProfile).toMatchObject({
      id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', source: 'native', home: expect.any(String), conversationRoot: expect.stringMatching(/sessions$/),
    });
  });

  it('keeps the name a launch is given (trimmed) for its conversation, whether or not its CLI takes one', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    const codex = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex', name: '  Fix the login page  ' });
    expect(codex.status).toBe(202);
    expect(vi.mocked(registry.beginPendingLaunch).mock.calls[0]![1]!.name).toBe('Fix the login page');
    // Codex has no name of its own: its command line has none.
    expect(vi.mocked(multiplexer.runCommandLine).mock.calls[0]![1]).not.toContain('Fix the login page');

    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    const blank = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex', name: '   ' });
    expect(blank.status).toBe(202);
    expect(vi.mocked(registry.beginPendingLaunch).mock.calls[1]![1]).not.toHaveProperty('name');
  });

  it('keeps the claim and never re-sends when dispatch cannot be confirmed', async () => {
    const session = makeSession({ status: 'ready', turnPhase: 'replying' });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);
    vi.mocked(multiplexer.runCommandLine).mockRejectedValueOnce(new Error('tmux went away mid-send'));

    const response = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:codex' });

    expect(response.status).toBe(503);
    expect(response.body.error).toContain('不會重送');
    expect(multiplexer.runCommandLine).toHaveBeenCalledTimes(1);
    expect(registry.rollbackPendingLaunch).not.toHaveBeenCalled();
    expect(registry.commitConversationLaunch).not.toHaveBeenCalled();
    expect(registry.updateSession).toHaveBeenCalledWith(session.id, { lastError: expect.stringContaining('不會重送') });
    expect(registry.releaseLaunchAttempt).toHaveBeenCalledTimes(1);
  });

  it('refuses a profile whose saved launch settings cannot build a command', async () => {
    vi.mocked(launchProfiles.getLaunchProfileCatalog).mockResolvedValueOnce({
      profiles: [{
        id: 'janus:bad', provider: 'codex', label: 'codex · bad', source: 'janus',
        profileName: '--help', home: '/private/janus/bad', conversationRoot: '/private/janus/bad/sessions', executable: '/opt/janus/bin/janus',
      }],
      discoveredAt: '2026-09-23T00:00:00.000Z', problems: [], extraSourcesAvailable: true,
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());

    const response = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'janus:bad' });

    expect(response.status).toBe(409);
    expect(registry.beginPendingLaunch).not.toHaveBeenCalled();
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('launches Janus through the discovered absolute executable and never exposes its paths', async () => {
    const session = makeSession();
    vi.mocked(launchProfiles.getLaunchProfileCatalog).mockResolvedValueOnce({
      profiles: [{
        id: 'janus:codex-work', provider: 'codex', label: 'codex · work', source: 'janus',
        profileName: 'work', home: '/private/janus/work/codex',
        conversationRoot: '/private/janus/work/codex/sessions', executable: '/opt/janus/bin/janus',
      }],
      discoveredAt: '2026-09-23T00:00:00.000Z', problems: [], extraSourcesAvailable: true,
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(session);

    const response = await request(createApp())
      .post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'janus:codex-work' });

    expect(response.status).toBe(202);
    expect(multiplexer.runCommandLine).toHaveBeenCalledWith(session.tmuxName, [
      'env', 'HEAVY_RUN_SESSION=codex-cli:sess-1', '/opt/janus/bin/janus', 'run', 'work', '-c', 'check_for_update_on_startup=false', '--no-daemon',
    ]);
    expect(JSON.stringify(response.body)).not.toContain('/private/janus');
    expect(JSON.stringify(response.body)).not.toContain('/opt/janus');
    const snapshot = vi.mocked(registry.beginPendingLaunch).mock.calls[0]![1]!.launchProfile;
    expect(snapshot?.conversationRoot).toBe('/private/janus/work/codex/sessions');
  });
});

describe('POST /api/sessions/:id/launch — a CLI that is not installed', () => {
  it('refuses at once, naming the command, and sends nothing', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(commandCheck.checkCommandAvailable).mockResolvedValueOnce('missing');

    const res = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:agy' });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'launch_cli_not_found', params: { command: 'agy' } });
    expect(commandCheck.checkCommandAvailable).toHaveBeenCalledWith('agy', { tmuxName: 'hestia-sess-1', cwd: PROJECT_DIR });
    expect(registry.beginPendingLaunch).not.toHaveBeenCalled();
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('launches as before when the check cannot tell', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession());
    vi.mocked(commandCheck.checkCommandAvailable).mockResolvedValueOnce('unknown');

    const res = await request(createApp()).post('/api/sessions/sess-1/launch').set('Authorization', auth).send({ profileId: 'native:agy' });

    expect(res.status).toBe(202);
    expect(multiplexer.runCommandLine).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/sessions/:id/launch/cancel', () => {
  const LAUNCHED_AT = '2026-10-09T06:00:00.000Z';
  const launching = () => makeSession({
    status: 'launching',
    launchPending: {
      provider: 'gemini', providerSessionId: null, providerLaunchedAt: LAUNCHED_AT, previousStatus: 'idle',
      launchProfile: { id: 'native:agy', provider: 'gemini', source: 'native', delegate: { kind: 'native', executable: 'agy' } },
    },
  });
  const cancel = () => request(createApp()).post('/api/sessions/sess-1/launch/cancel').set('Authorization', auth).send({});

  it('resets the pane and puts the session back as it was before the launch', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(launching());
    vi.mocked(registry.claimPendingLaunch).mockResolvedValueOnce(launching());
    vi.mocked(registry.rollbackPendingLaunch).mockResolvedValueOnce(makeSession({ status: 'idle' }));

    const res = await cancel();

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('idle');
    expect(multiplexer.restartSession).toHaveBeenCalledWith('hestia-sess-1', PROJECT_DIR);
    // No error left behind, and never a newer launch undone.
    expect(registry.rollbackPendingLaunch).toHaveBeenCalledWith('sess-1', null, LAUNCHED_AT);
    expect(vi.mocked(multiplexer.restartSession).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(registry.rollbackPendingLaunch).mock.invocationCallOrder[0]!);
  });

  it('has nothing to cancel when no launch is waiting', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'idle' }));
    const res = await cancel();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('no_launch_to_cancel');
    expect(multiplexer.restartSession).not.toHaveBeenCalled();
  });

  it('leaves a launch whose request is still being sent to that request', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(launching());
    vi.mocked(registry.ownsLaunchAttemptLocally).mockReturnValueOnce(true);
    const res = await cancel();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('no_launch_to_cancel');
    expect(registry.ownsLaunchAttemptLocally).toHaveBeenCalledWith('sess-1', LAUNCHED_AT);
    expect(multiplexer.restartSession).not.toHaveBeenCalled();
    expect(registry.rollbackPendingLaunch).not.toHaveBeenCalled();
  });

  it('keeps the launch waiting when the pane cannot be reset', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(launching());
    vi.mocked(registry.claimPendingLaunch).mockResolvedValueOnce(launching());
    vi.mocked(multiplexer.restartSession).mockRejectedValueOnce(new Error('tmux gone'));
    const res = await cancel();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('pane_reset_failed');
    expect(registry.rollbackPendingLaunch).not.toHaveBeenCalled();
  });

  it('404s for a session that is not there', async () => {
    vi.mocked(registry.getSession).mockResolvedValueOnce(undefined);
    expect((await cancel()).status).toBe(404);
  });
});

describe('auth gate', () => {
  it('401s every sessions route without a login token', async () => {
    const app = createApp();
    const res = await request(app).get('/api/sessions');
    expect(res.status).toBe(401);
  });
});

describe('switching to an earlier conversation in the same tmux', () => {
  let transcriptRoot: string;
  let transcriptFile: string;
  const TARGET_SID = 'a13782f4-715f-4abc-9233-2207319a1234';

  beforeEach(async () => {
    transcriptRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-switch-route-'));
    const projectDir = path.join(transcriptRoot, 'project');
    await mkdir(projectDir);
    transcriptFile = path.join(projectDir, TARGET_SID + '.jsonl');
    await writeFile(transcriptFile, JSON.stringify({ type: 'file-history-snapshot' }) + '\n');
  });

  afterEach(async () => { await rm(transcriptRoot, { recursive: true, force: true }); });

  // #1 = ended Claude conversation (the target); #2 = whatever runs now.
  function twoConversationSession(running: { provider: 'claude' | 'codex' | null; status: ManagedSession['status']; turnPhase?: ManagedSession['turnPhase'] }, targetOverrides = {}): ManagedSession {
    const claudeProfile = { id: 'native:claude', provider: 'claude' as const, source: 'native' as const, home: transcriptRoot, conversationRoot: transcriptRoot, delegate: { kind: 'native' as const, executable: TRUE_BIN } };
    const base = {
      kind: 'cli' as const, endReason: null, lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null,
      pendingInteraction: null, transcriptError: null, turns: [],
    };
    const target = {
      ...base, id: 'conversation-1', sequence: 1, provider: 'claude' as const, runtimeId: 'claude-code' as const, launchProfile: claudeProfile,
      providerSessionId: TARGET_SID, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T01:00:00Z', startReason: 'launch' as const,
      endReason: 'relaunch' as const, transcript: { state: 'resolved' as const, identity: 'pinned_id' as const, file: transcriptFile },
      ...targetOverrides,
    };
    const current = running.provider ? [{
      ...base, id: 'conversation-2', sequence: 2, provider: running.provider,
      runtimeId: running.provider === 'codex' ? 'codex-cli' as const : 'claude-code' as const, launchProfile: null,
      providerSessionId: null, startedAt: '2026-01-02T00:00:00Z', endedAt: null, startReason: 'relaunch' as const,
      transcript: { state: 'pending' as const, identity: null, file: null },
    }] : [];
    return makeSession({
      provider: running.provider, status: running.status, turnPhase: running.turnPhase,
      activeConversationId: running.provider ? 'conversation-2' : null,
      conversations: [target, ...current],
    });
  }

  it('asks a running Claude to stop and /exit, then claims the switch for polling to launch', async () => {
    const session = twoConversationSession({ provider: 'claude', status: 'ready', turnPhase: 'replying' });
    vi.mocked(registry.getSession).mockResolvedValue(session);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('alive');

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith('sess-1', expect.objectContaining({
      conversationId: 'conversation-2', targetConversationId: 'conversation-1', phase: 'waiting_exit',
      launchArgv: ['env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1', 'HEAVY_RUN_SESSION=claude-code:sess-1', TRUE_BIN, '--resume', TARGET_SID], exitProvider: 'claude',
    }));
    expect(vi.mocked(multiplexer.sendKey).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(multiplexer.submitText).mock.invocationCallOrder[0]!);
    expect(multiplexer.sendKey).toHaveBeenCalledWith(session.tmuxName, 'Escape');
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '/exit');
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
    expect(registry.releaseClearAttempt).toHaveBeenCalled();
  });

  it('exits a running Codex through its own verified exit key, interrupting a reply first', async () => {
    const session = twoConversationSession({ provider: 'codex', status: 'ready', turnPhase: 'replying' });
    vi.mocked(registry.getSession).mockResolvedValue(session);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('alive');

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(multiplexer.sessionLiveness).toHaveBeenCalledWith(session.tmuxName, { commands: ['codex'], wrappers: ['node'] });
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith('sess-1', expect.objectContaining({ phase: 'waiting_exit', exitProvider: 'codex' }));
    expect(vi.mocked(multiplexer.sendKey).mock.calls).toEqual([[session.tmuxName, 'Escape'], [session.tmuxName, 'C-c']]);
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('exits a replying Agy through /exit, interrupting its reply with Escape first', async () => {
    const session = twoConversationSession({ provider: 'codex', status: 'ready', turnPhase: 'replying' });
    const agyRunning = {
      ...session, provider: 'gemini' as const, runtimeId: 'agy' as const,
      conversations: session.conversations!.map((conversation) => conversation.id === 'conversation-2'
        ? { ...conversation, provider: 'gemini' as const, runtimeId: 'agy' as const }
        : conversation),
    };
    vi.mocked(registry.getSession).mockResolvedValue(agyRunning);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('alive');

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(multiplexer.sessionLiveness).toHaveBeenCalledWith(session.tmuxName, { commands: ['agy'], wrappers: [] });
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith('sess-1', expect.objectContaining({ phase: 'waiting_exit', exitProvider: 'gemini' }));
    expect(multiplexer.sendKey).toHaveBeenCalledWith(session.tmuxName, 'Escape');
    expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '/exit');
    expect(vi.mocked(multiplexer.sendKey).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(multiplexer.submitText).mock.invocationCallOrder[0]!);
  });

  it('goes straight to asking the user when the running runtime has no verified exit', async () => {
    const session = twoConversationSession({ provider: 'codex', status: 'ready' });
    const unknownRuntime = {
      ...session,
      conversations: session.conversations!.map((conversation) => conversation.id === 'conversation-2'
        ? { ...conversation, runtimeId: 'legacy-unknown' as const }
        : conversation),
    };
    vi.mocked(registry.getSession).mockResolvedValue(unknownRuntime);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('unknown');

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(202);
    // Without a driver only a plain shell is recognizable.
    expect(multiplexer.sessionLiveness).toHaveBeenCalledWith(session.tmuxName, { commands: [], wrappers: [] });
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith('sess-1', expect.objectContaining({ phase: 'awaiting_force', exitProvider: 'codex' }));
    expect(multiplexer.submitText).not.toHaveBeenCalled();
    expect(multiplexer.sendKey).not.toHaveBeenCalled();
  });

  it('needs no exit at all when the pane is already a shell in the session cwd', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(twoConversationSession({ provider: null, status: 'idle' }));
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('dead');

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith('sess-1', expect.objectContaining({ conversationId: null, phase: 'waiting_exit' }));
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('refuses with recovery_cwd_missing when the tmux has to be reopened in a folder that is gone', async () => {
    const session = twoConversationSession({ provider: null, status: 'dead' });
    vi.mocked(registry.getSession).mockResolvedValue({ ...session, cwd: path.join(transcriptRoot, 'gone') });
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(false);

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('recovery_cwd_missing');
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
    expect(multiplexer.openSession).not.toHaveBeenCalled();
  });

  it('refuses a conversation that cannot be continued, with the reason, and claims nothing', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(twoConversationSession({ provider: 'claude', status: 'ready' }, { provider: 'codex' }));

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(response.body.error).toContain('codex');
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
    expect(multiplexer.submitText).not.toHaveBeenCalled();
  });

  it('force resets the pane only while a switch is awaiting that decision', async () => {
    const awaiting = makeSession({ status: 'launching', clearPending: {
      attemptId: 'a1', conversationId: null, targetConversationId: 'conversation-1', newProviderSessionId: TARGET_SID,
      launchArgv: [], startedAt: 'now', previousStatus: 'ready', phase: 'awaiting_force', launchStartedAt: null,
    } });
    vi.mocked(registry.getSession).mockResolvedValueOnce(awaiting);
    vi.mocked(registry.setPendingExitPhase).mockResolvedValueOnce(awaiting);
    const forced = await request(createApp()).post('/api/sessions/sess-1/conversation-switch/force').set('Authorization', auth);
    expect(forced.status).toBe(200);
    expect(multiplexer.restartSession).toHaveBeenCalledWith(awaiting.tmuxName, awaiting.cwd);
    expect(registry.setPendingExitPhase).toHaveBeenCalledWith('sess-1', 'a1', 'awaiting_force', 'waiting_exit');

    vi.mocked(registry.getSession).mockResolvedValueOnce(makeSession({ status: 'ready' }));
    const nothingPending = await request(createApp()).post('/api/sessions/sess-1/conversation-switch/force').set('Authorization', auth);
    expect(nothingPending.status).toBe(409);
    expect(multiplexer.restartSession).toHaveBeenCalledTimes(1);
  });

  it('cancel drops the switch and restores the previous state, but not once the launch was sent', async () => {
    const pending = (phase: 'awaiting_force' | 'launching') => makeSession({ status: 'launching', clearPending: {
      attemptId: 'a1', conversationId: null, targetConversationId: 'conversation-1', newProviderSessionId: TARGET_SID,
      launchArgv: [], startedAt: 'now', previousStatus: 'ready', phase, launchStartedAt: null,
    } });
    vi.mocked(registry.getSession).mockResolvedValueOnce(pending('awaiting_force'));
    vi.mocked(registry.failPendingClear).mockResolvedValueOnce(makeSession({ status: 'ready' }));
    const cancelled = await request(createApp()).post('/api/sessions/sess-1/conversation-switch/cancel').set('Authorization', auth);
    expect(cancelled.status).toBe(200);
    expect(registry.failPendingClear).toHaveBeenCalledWith('sess-1', 'a1', null, { exited: false });

    vi.mocked(registry.getSession).mockResolvedValueOnce(pending('launching'));
    const tooLate = await request(createApp()).post('/api/sessions/sess-1/conversation-switch/cancel').set('Authorization', auth);
    expect(tooLate.status).toBe(409);
    expect(registry.failPendingClear).toHaveBeenCalledTimes(1);
  });

  describe('a /clear whose old CLI did not exit (建立新的對話)', () => {
    const clearPending = (phase: 'waiting_exit' | 'awaiting_force' | 'launching') => makeSession({ status: 'launching', clearPending: {
      attemptId: 'c1', conversationId: 'conversation-1', newProviderSessionId: null,
      launchArgv: [], startedAt: 'now', previousStatus: 'ready', previousTurnPhase: 'replying', phase, launchStartedAt: null,
    } });
    const post = (path: string) => request(createApp()).post(`/api/sessions/sess-1/${path}`).set('Authorization', auth);

    it('force resets the pane and lets the new conversation start, only while awaiting that decision', async () => {
      vi.mocked(registry.getSession).mockResolvedValueOnce(clearPending('awaiting_force'));
      vi.mocked(registry.setPendingExitPhase).mockResolvedValueOnce(clearPending('waiting_exit'));
      const forced = await post('clear/force');
      expect(forced.status).toBe(200);
      expect(multiplexer.restartSession).toHaveBeenCalledWith('hestia-sess-1', expect.any(String));
      expect(registry.setPendingExitPhase).toHaveBeenCalledWith('sess-1', 'c1', 'awaiting_force', 'waiting_exit');

      vi.mocked(registry.getSession).mockResolvedValueOnce(clearPending('waiting_exit'));
      const tooEarly = await post('clear/force');
      expect(tooEarly.body.code).toBe('no_clear_awaiting_force');
      expect(multiplexer.restartSession).toHaveBeenCalledTimes(1);
    });

    it('cancel drops the clear and leaves the CLI running, but not once the new one was sent', async () => {
      vi.mocked(registry.getSession).mockResolvedValueOnce(clearPending('awaiting_force'));
      vi.mocked(registry.failPendingClear).mockResolvedValueOnce(makeSession({ status: 'ready' }));
      expect((await post('clear/cancel')).status).toBe(200);
      expect(registry.failPendingClear).toHaveBeenCalledWith('sess-1', 'c1', null, { exited: false });

      vi.mocked(registry.getSession).mockResolvedValueOnce(clearPending('launching'));
      expect((await post('clear/cancel')).body.code).toBe('no_clear_to_cancel');
      expect(registry.failPendingClear).toHaveBeenCalledTimes(1);
    });

    it('never acts on the other kind: a switch is not a clear and vice versa', async () => {
      const switchPending = makeSession({ status: 'launching', clearPending: {
        attemptId: 'a1', conversationId: null, targetConversationId: 'conversation-1', newProviderSessionId: TARGET_SID,
        launchArgv: [], startedAt: 'now', previousStatus: 'ready', phase: 'awaiting_force', launchStartedAt: null,
      } });
      vi.mocked(registry.getSession).mockResolvedValueOnce(switchPending);
      expect((await post('clear/force')).body.code).toBe('no_clear_awaiting_force');
      vi.mocked(registry.getSession).mockResolvedValueOnce(switchPending);
      expect((await post('clear/cancel')).body.code).toBe('no_clear_to_cancel');
      vi.mocked(registry.getSession).mockResolvedValueOnce(clearPending('awaiting_force'));
      expect((await post('conversation-switch/force')).body.code).toBe('no_switch_awaiting_force');
      vi.mocked(registry.getSession).mockResolvedValueOnce(clearPending('awaiting_force'));
      expect((await post('conversation-switch/cancel')).body.code).toBe('no_switch_to_cancel');
      expect(multiplexer.restartSession).not.toHaveBeenCalled();
      expect(registry.failPendingClear).not.toHaveBeenCalled();
    });
  });
});

describe('reopening a Codex conversation', () => {
  // A UUIDv7 thread id: Codex files its rollout under the id's own date.
  const THREAD = '01a10a0a-577d-78f0-b390-d594bfdf9eac';
  let home: string;
  let rollout: string;

  beforeEach(async () => {
    accountLimitedUntil.mockResolvedValue(null);
    home = await mkdtemp(path.join(os.tmpdir(), 'codex-resume-route-'));
    const day = path.join(home, 'sessions', '2026', '10', '05');
    await mkdir(day, { recursive: true });
    rollout = path.join(day, `rollout-2026-10-05T11-10-12-${THREAD}.jsonl`);
    await writeFile(rollout, JSON.stringify({ type: 'session_meta', payload: { id: THREAD, session_id: THREAD, cwd: PROJECT_DIR } }) + '\n');
  });

  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  function codexConversation(overrides = {}) {
    return {
      id: 'conversation-1', sequence: 1, kind: 'cli' as const, provider: 'codex' as const, runtimeId: 'codex-cli' as const,
      launchProfile: { id: 'native:codex', provider: 'codex' as const, runtimeId: 'codex-cli' as const, source: 'native' as const, home, conversationRoot: path.join(home, 'sessions'), args: [], delegate: { kind: 'native' as const, executable: TRUE_BIN } },
      providerSessionId: THREAD, startedAt: '2026-10-05T03:10:00Z', endedAt: null, startReason: 'launch' as const, endReason: null,
      transcript: { state: 'resolved' as const, identity: 'verified_metadata' as const, file: rollout },
      lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null,
      transcriptError: null, turns: [{ index: 1, user: { text: 'hi', at: null }, assistant: { text: 'hello', at: null } }],
      ...overrides,
    };
  }

  it('recovers a dead tmux with `codex resume --no-daemon -C <folder> <thread>` from the saved profile', async () => {
    const conversation = codexConversation();
    const old = makeSession({
      provider: 'codex', runtimeId: 'codex-cli', providerSessionId: THREAD, status: 'dead',
      launchProfile: conversation.launchProfile, activeConversationId: conversation.id, conversations: [conversation],
    });
    vi.mocked(registry.getSession).mockResolvedValueOnce(old);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(false);

    const response = await request(createApp()).post('/api/sessions/sess-1/recover-claude').set('Authorization', auth);

    expect(response.status).toBe(202);
    // The poller sends it once the pane is a shell, and commits it once the pane holds that thread.
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith(old.id, expect.objectContaining({ launchArgv: [
      'env', 'HEAVY_RUN_SESSION=codex-cli:sess-1', `CODEX_HOME=${home}`, TRUE_BIN, 'resume', '-c', 'check_for_update_on_startup=false', '--no-daemon', '-C', PROJECT_DIR, THREAD,
    ] }));
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });

  it('switches back to an ended Codex conversation in the same tmux', async () => {
    const session = makeSession({ status: 'idle', conversations: [codexConversation({ endedAt: '2026-10-05T04:00:00Z', endReason: 'provider_switch' })] });
    vi.mocked(registry.getSession).mockResolvedValue(session);
    vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
    vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('dead');

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(202);
    expect(registry.beginConversationSwitch).toHaveBeenCalledWith('sess-1', expect.objectContaining({
      targetConversationId: 'conversation-1', newProviderSessionId: THREAD,
      launchArgv: ['env', 'HEAVY_RUN_SESSION=codex-cli:sess-1', `CODEX_HOME=${home}`, TRUE_BIN, 'resume', '-c', 'check_for_update_on_startup=false', '--no-daemon', '-C', PROJECT_DIR, THREAD],
    }));
  });

  it('refuses to reopen a conversation whose account is over its limit, saying when it resets', async () => {
    accountLimitedUntil.mockResolvedValue('2026-10-05T06:26:00.000Z');
    const session = makeSession({ status: 'idle', conversations: [codexConversation({ endedAt: '2026-10-05T04:00:00Z', endReason: 'provider_switch' })] });
    vi.mocked(registry.getSession).mockResolvedValue(session);

    const response = await request(createApp()).post('/api/sessions/sess-1/conversations/conversation-1/resume').set('Authorization', auth);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'resume_account_limited', params: { until: '2026-10-05T06:26:00.000Z' } });
    expect(accountLimitedUntil).toHaveBeenCalledWith(expect.objectContaining({ id: 'native:codex' }));
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
    expect(multiplexer.runCommandLine).not.toHaveBeenCalled();
  });
});

describe('GET /api/sessions/:id, the session shape', () => {
  it('leaves out the legacy turns for a client asking for shape=v1, keeps them for an older one', async () => {
    const app = createApp();
    vi.mocked(registry.getSession).mockResolvedValue(makeSession({ id: 's-shape' }));
    const older = await request(app).get('/api/sessions/s-shape').set('Authorization', auth);
    const current = await request(app).get('/api/sessions/s-shape?shape=v1').set('Authorization', auth);
    expect(older.status).toBe(200);
    expect(older.body).toHaveProperty('turns');
    expect(older.body).toHaveProperty('status');
    expect(current.status).toBe(200);
    expect(current.body).not.toHaveProperty('turns');
    expect(current.body).not.toHaveProperty('status');
    expect(current.body.id).toBe('s-shape');
  });
});

describe('restarting a CLI started in a terminal session for its full state (terminal_cli_restart)', () => {
  let transcriptRoot: string;
  let transcriptFile: string;
  const SID = '7f2a1c3e-1d4b-4c6a-8e9f-0a1b2c3d4e5f';

  beforeEach(async () => {
    transcriptRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-restart-route-'));
    const projectDir = path.join(transcriptRoot, 'project');
    await mkdir(projectDir);
    transcriptFile = path.join(projectDir, SID + '.jsonl');
    await writeFile(transcriptFile, JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n');
  });

  afterEach(async () => { await rm(transcriptRoot, { recursive: true, force: true }); });

  // The conversation a `claude` typed into a terminal session became (registry/index.ts becomeConversationFromTerminal).
  function turned(overrides: Partial<ManagedSession> = {}): ManagedSession {
    const profile = { id: 'native:claude', provider: 'claude' as const, runtimeId: 'claude-code' as const, source: 'native' as const, home: transcriptRoot, conversationRoot: transcriptRoot, delegate: { kind: 'native' as const, executable: TRUE_BIN } };
    return makeSession({
      provider: 'claude', runtimeId: 'claude-code', status: 'ready', turnPhase: 'idle', providerSessionId: SID, providerSessionFile: transcriptFile,
      launchProfile: profile, activeConversationId: 'c-terminal', sessionKind: 'conversation',
      conversations: [{
        kind: 'cli', id: 'c-terminal', sequence: 1, provider: 'claude', runtimeId: 'claude-code', launchProfile: profile, providerSessionId: SID,
        startedAt: '2026-11-16T00:00:00Z', endedAt: null, endReason: null, startReason: 'terminal', transcriptTurnOffset: 0,
        transcript: { state: 'resolved', identity: 'pinned_id', file: transcriptFile },
        lastUserMessageAt: null, lastUserMessageText: null, deliveryUnconfirmedText: null, pendingInteraction: null, transcriptError: null, turns: [],
      }],
      ...overrides,
    } as Partial<ManagedSession>);
  }
  const restart = () => request(createApp()).post('/api/sessions/sess-1/restart-cli').set('Authorization', auth);

  it('says so on the session while that CLI runs without the hook, and no longer once the hook has written', () => {
    expect(toPublicManagedSession(turned()).restartForFullState).toBe(true);
    expect(toPublicManagedSession(turned({ agentHook: { turn: 'none', at: '2026-11-16T00:01:00Z' } })).restartForFullState).toBe(false);
    // Ended (back at the shell): 繼續 continues it with the hook already.
    const ended = turned();
    ended.conversations![0]!.endedAt = '2026-11-16T00:02:00Z';
    expect(toPublicManagedSession(ended).restartForFullState).toBe(false);
    // A conversation Hestia launched; a CLI without such a hook (Codex).
    const launched = turned();
    launched.conversations![0]!.startReason = 'launch';
    expect(toPublicManagedSession(launched).restartForFullState).toBe(false);
    expect(toPublicManagedSession(turned({ provider: 'codex' })).restartForFullState).toBe(false);
  });

  it('ends the idle CLI with its verified exit and resumes the same conversation with Hestia’s launch settings', async () => {
    const { addLaunchSettings } = await import('../../src/runtimes/launch-settings.js');
    const remove = addLaunchSettings('claude-code', () => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'hestia-hook' }] }] } }));
    try {
      const session = turned();
      vi.mocked(registry.getSession).mockResolvedValue(session);
      vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
      vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('alive');

      const response = await restart();

      expect(response.status).toBe(202);
      const attempt = vi.mocked(registry.beginConversationSwitch).mock.calls[0]!;
      expect(attempt[1]).toMatchObject({ conversationId: 'c-terminal', targetConversationId: 'c-terminal', phase: 'waiting_exit', exitProvider: 'claude' });
      expect(attempt[2]).toEqual({ restart: true });
      const argv = attempt[1].launchArgv!;
      expect(argv).toEqual(expect.arrayContaining([TRUE_BIN, '--resume', SID, '--settings']));
      expect(JSON.stringify(settingsOf(argv))).toContain('hestia-hook');
      expect(multiplexer.submitText).toHaveBeenCalledWith(session.tmuxName, '/exit');
    } finally {
      remove();
    }
  });

  it('leaves a CLI that is replying or waiting on a prompt alone', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(turned({ turnPhase: 'replying' }));
    const replying = await restart();
    expect([replying.status, replying.body.code]).toEqual([409, 'cli_busy']);
    vi.mocked(registry.getSession).mockResolvedValue(turned({ pendingInteraction: { toolName: 'Bash' } as never }));
    expect((await restart()).body.code).toBe('cli_busy');
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('is refused where it isn’t offered: once the hook has written, or for a conversation Hestia launched', async () => {
    vi.mocked(registry.getSession).mockResolvedValue(turned({ agentHook: { turn: 'ended', at: '2026-11-16T00:01:00Z' } }));
    const hooked = await restart();
    expect([hooked.status, hooked.body.code]).toEqual([409, 'restart_not_offered']);
    const launched = turned();
    launched.conversations![0]!.startReason = 'launch';
    vi.mocked(registry.getSession).mockResolvedValue(launched);
    expect((await restart()).body.code).toBe('restart_not_offered');
    expect(registry.beginConversationSwitch).not.toHaveBeenCalled();
  });

  it('a CLI that exited by itself is continued with Hestia’s launch settings (繼續)', async () => {
    const { addLaunchSettings } = await import('../../src/runtimes/launch-settings.js');
    const remove = addLaunchSettings('claude-code', () => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'hestia-hook' }] }] } }));
    try {
      const session = turned({ status: 'idle', provider: null, activeConversationId: null });
      session.conversations![0]!.endedAt = '2026-11-16T00:02:00Z';
      session.conversations![0]!.endReason = 'exit' as never;
      vi.mocked(registry.getSession).mockResolvedValue(session);
      vi.mocked(multiplexer.sessionExists).mockResolvedValueOnce(true);
      vi.mocked(multiplexer.sessionLiveness).mockResolvedValueOnce('dead');

      const response = await request(createApp()).post('/api/sessions/sess-1/conversations/c-terminal/resume').set('Authorization', auth);

      expect(response.status).toBe(202);
      const argv = vi.mocked(registry.beginConversationSwitch).mock.calls[0]![1].launchArgv!;
      expect(argv).toEqual(expect.arrayContaining(['--resume', SID, '--settings']));
      expect(JSON.stringify(settingsOf(argv))).toContain('hestia-hook');
    } finally {
      remove();
    }
  });
});
