import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../src/spawn/ports.js';
import { createOwnStarts, OWN_START_GIVE_UP_MS, type OwnStartPorts } from '../../src/spawn/own-start.js';
import { CLI_SETTLE_MS } from '../../src/spawn/startup.js';

// A conversation of the person's own started for them with its first
// message (ModuleHost.sessions.start, 工單 Q-T1224): a plain session of the
// project, its CLI launched, the folder's trust prompt answered for them
// before anything is typed, then the message — against fake ports.

const view = (patch: Partial<SessionView> = {}): SessionView => ({
  running: true, switching: false, phase: 'idle', lastTurnAt: null, lastSentAt: null,
  profileId: 'claude-b', provider: 'claude', launching: false, startupPrompt: null, interaction: false, lastError: null,
  ...patch,
});

function world(options: { trustPrompt?: boolean; launch?: { ok: true } | { ok: false; reason: string }; inProject?: boolean; createFails?: boolean } = {}) {
  const w = {
    now: new Date('2026-12-13T10:00:00.000Z'),
    sessions: new Map<string, SessionView>(),
    created: [] as { sessionId: string; cwd: string; projectId: string; alias: string }[],
    calls: [] as string[],
    sent: [] as string[],
    held: [] as { sessionId: string; message: string }[],
  };
  const ports: OwnStartPorts = {
    now: () => w.now,
    newSessionId: () => 'own-1',
    folderInProject: async (_projectId, folder) => (options.inProject === false ? null : `/real${folder}`),
    async createSession(input) {
      if (options.createFails) throw new Error('tmux refused');
      w.created.push(input);
      w.sessions.set(input.sessionId, view({ running: false, provider: null, phase: null, profileId: null }));
    },
    async launch(sessionId, profileId) {
      w.calls.push(`launch ${profileId}`);
      const result = options.launch ?? { ok: true };
      if (result.ok) w.sessions.set(sessionId, view({ startupPrompt: options.trustPrompt ? 'workspace_trust' : null }));
      return result;
    },
    readChild: async (id) => w.sessions.get(id) ?? null,
    async answerTrust(id) {
      w.calls.push('trust');
      w.sessions.set(id, { ...w.sessions.get(id)!, startupPrompt: null });
      return 'answered';
    },
    async send(id, text) {
      w.calls.push('send');
      w.sent.push(text);
      w.sessions.set(id, { ...w.sessions.get(id)!, phase: 'replying' });
      return { status: 'sent' };
    },
    checkDelivered: async () => 'exact',
    readScreen: async () => ({ screen: { kind: 'input_ready' }, tail: '❯' }),
    answerScreen: async () => 'answered',
    async hold(sessionId, message) { w.held.push({ sessionId, message }); return { ok: true }; },
  };
  return { w, ports };
}

const input = { projectId: 'p1', folder: '/r-ticket-t1', title: '工單', message: '接著做工單', profileId: 'claude-b' };

async function stepFor(starts: ReturnType<typeof createOwnStarts>, w: { now: Date }, times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    w.now = new Date(w.now.getTime() + CLI_SETTLE_MS + 1_000);
    await starts.stepAll();
  }
}

describe('a conversation the app starts for the person', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('is a plain session of the project in the resolved folder, made before the call returns, its CLI launched at once', async () => {
    const { w, ports } = world();
    const starts = createOwnStarts(ports, { scheduler: null });
    expect(await starts.start(input)).toEqual({ ok: true, sessionId: 'own-1' });
    expect(w.created).toEqual([{ sessionId: 'own-1', cwd: '/real/r-ticket-t1', projectId: 'p1', alias: '工單' }]);
    expect(w.calls).toEqual(['launch claude-b']);
  });

  it('answers the folder\'s trust prompt for the person before typing its first message', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { w, ports } = world({ trustPrompt: true });
    const starts = createOwnStarts(ports, { scheduler: null });
    await starts.start(input);
    await stepFor(starts, w, 6);
    expect(w.calls.filter((call) => call !== 'launch claude-b')).toEqual(['trust', 'send']);
    expect(w.sent).toEqual(['接著做工單']);
  });

  it('types the message once and is done when it went in', async () => {
    const { w, ports } = world();
    const starts = createOwnStarts(ports, { scheduler: null });
    await starts.start(input);
    await stepFor(starts, w, 4);
    w.sessions.set('own-1', view({ phase: 'idle', lastTurnAt: w.now.toISOString() }));
    await stepFor(starts, w, 3);
    expect(w.sent).toEqual(['接著做工單']);
    expect(starts.pending()).toEqual([]);
  });

  it('is refused for a folder that is none of the project\'s, and when its session can\'t be made', async () => {
    expect(await createOwnStarts(world({ inProject: false }).ports, { scheduler: null }).start(input)).toMatchObject({ ok: false, code: 'path_outside_project' });
    expect(await createOwnStarts(world({ createFails: true }).ports, { scheduler: null }).start(input)).toMatchObject({ ok: false, code: 'session_create_failed' });
  });

  it('still answers ok when the launch then fails: the conversation was made, and the failure is logged', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { w, ports } = world({ launch: { ok: false, reason: 'no such CLI' } });
    const starts = createOwnStarts(ports, { scheduler: null });
    expect(await starts.start(input)).toEqual({ ok: true, sessionId: 'own-1' });
    expect(starts.pending()).toEqual([]);
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('own_start_failed'));
    expect(w.held).toHaveLength(1);
  });

  // 2026-12-24: the trust question was answered after the start had given up, and the message was never sent.
  it.each([
    ['a screen left to the person', 1, (w: ReturnType<typeof world>['w']) => { w.sessions.set('own-1', view({ interaction: true })); }],
    ['no input box in time', 1, (w: ReturnType<typeof world>['w']) => {
      w.sessions.set('own-1', view({ phase: null }));
      w.now = new Date(w.now.getTime() + 11 * 60_000);
    }],
  ])('leaves its message with the held ones, once and untyped: %s', async (_name, steps, stuck) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { w, ports } = world();
    const starts = createOwnStarts(ports, { scheduler: null });
    await starts.start(input);
    await starts.stepAll();
    stuck(w);
    await stepFor(starts, w, steps + 2);
    expect(w.held).toEqual([{ sessionId: 'own-1', message: '接著做工單' }]);
    expect(w.sent).toEqual([]);
    expect(starts.pending()).toEqual([]);
  });

  it('the host stopping: a message not typed yet is held, one typed already is not', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const early = world();
    const starting = createOwnStarts(early.ports, { scheduler: null });
    await starting.start(input);
    await starting.handOverAll();
    expect(early.w.held).toEqual([{ sessionId: 'own-1', message: '接著做工單' }]);
    const late = world();
    const typed = createOwnStarts(late.ports, { scheduler: null });
    await typed.start(input);
    await stepFor(typed, late.w, 4);
    expect(late.w.sent).toEqual(['接著做工單']);
    await typed.handOverAll();
    expect(late.w.held).toEqual([]);
  });

  // ADR 0113: on the host's schedule while one is starting, off it once none is.
  it('puts its step on the schedule while a start goes on, and takes it off once none does', async () => {
    const { w, ports } = world();
    const passes: { id: string; everyMs: number; run(): Promise<unknown> | void; stopped: boolean }[] = [];
    const scheduler = { every(pass: { id: string; everyMs: number; run(): Promise<unknown> | void }) { const entry = { ...pass, stopped: false }; passes.push(entry); return { wake() {}, run: async () => {}, stop() { entry.stopped = true; } }; } };
    const starts = createOwnStarts(ports, { scheduler, stepMs: 2_000 });
    await starts.start(input);
    expect(passes.map(({ id, everyMs, stopped }) => ({ id, everyMs, stopped }))).toEqual([{ id: 'own-start.step', everyMs: 2_000, stopped: false }]);
    for (let i = 0; i < 4; i += 1) { w.now = new Date(w.now.getTime() + CLI_SETTLE_MS + 1_000); await passes[0]!.run(); }
    w.sessions.set('own-1', view({ phase: 'idle', lastTurnAt: w.now.toISOString() }));
    for (let i = 0; i < 3 && !passes[0]!.stopped; i += 1) { w.now = new Date(w.now.getTime() + CLI_SETTLE_MS + 1_000); await passes[0]!.run(); }
    expect(w.sent).toEqual(['接著做工單']);
    expect(starts.pending()).toEqual([]);
    expect(passes[0]!.stopped).toBe(true);
  });

  it('lets go of a start still going past its limit', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { w, ports } = world();
    // A CLI that never comes up.
    ports.launch = async (sessionId) => { w.sessions.set(sessionId, view({ running: false, launching: true, switching: true, provider: 'claude' })); return { ok: true }; };
    const starts = createOwnStarts(ports, { scheduler: null });
    await starts.start(input);
    w.now = new Date(w.now.getTime() + OWN_START_GIVE_UP_MS + 1);
    await starts.stepAll();
    expect(starts.pending()).toEqual([]);
    expect(warned).toHaveBeenCalled();
  });
});
