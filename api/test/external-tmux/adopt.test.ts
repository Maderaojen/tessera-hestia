import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdoptions, type AdoptPorts } from '../../src/external-tmux/adopt.js';
import type { ScanDeps } from '../../src/external-tmux/scan.js';
import { claudeCodeRuntime } from '../../src/runtimes/claude-code.js';
import type { LaunchProfile } from '../../src/runtimes/launch-profile.js';
import type { MoveInStrategy, OutsideHolder } from '../../src/runtimes/types.js';
import type { AdoptRequest } from '../../src/contract/externalTmux.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'outside-panes');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');
const SEP = '|:hx:|';
const ID = '60b0002e-474c-4264-9609-b462b98b465b';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// A pretend user tmux with one Claude pane, whose screen and process the test changes as it goes.
const MENU_FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'exit-menus');
const exitMenu = (name: string) => readFileSync(path.join(MENU_FIXTURES, name), 'utf8');
// What Claude does on /exit in a world: ends, asks its background-work
// question (2.1.309's, three options), or shows something unknown; and
// whether a digit or Esc is answered.
type OnExit = 'end' | 'stay' | 'menu' | 'unknown_menu' | 'menu_stuck';

function world(options: { screen?: 'idle' | 'draft'; exits?: boolean; onExit?: OnExit; background?: boolean; escapeIgnored?: boolean; held?: (call: number) => OutsideHolder; strategy?: Partial<Extract<MoveInStrategy, { kind: 'resume' }>> } = {}) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'hestia-adopt-'));
  dirs.push(cwd);
  const state = { alive: true, screen: (options.screen ?? 'idle') as 'idle' | 'draft' | 'menu' | 'unknown_menu', sent: [] as string[][], heldCalls: 0, clock: 0, continued: 0 };
  const onExit: OnExit = options.onExit ?? (options.exits === false ? 'stay' : 'end');
  // A fake strategy: the move only ever calls these.
  const base = claudeCodeRuntime.moveIn as Extract<MoveInStrategy, { kind: 'resume' }>;
  const strategy: Extract<MoveInStrategy, { kind: 'resume' }> = {
    ...base,
    findConversation: async () => ({ status: 'resolved', conversation: { providerSessionId: ID, file: '/t.jsonl', profileId: 'native:claude' }, cwd, evidence: 'pid_file', version: '2.1.310' }),
    releaseCheck: { timeoutMs: 90_000, holder: async () => options.held?.(state.heldCalls++) ?? 'none' },
    backgroundWork: async () => (options.background ? { count: 1 } : null),
    ...options.strategy,
  };
  const driver = { ...claudeCodeRuntime, moveIn: strategy };
  const scan: ScanDeps = {
    run: async (_socket, args) => {
      if (args[0] === 'list-panes') return ['0', 1, 0, 'zsh', 0, '%0', 100, state.alive ? 'claude' : 'zsh', cwd, 1, 1].join(SEP);
      if (args[0] === 'capture-pane') {
        if (state.screen === 'menu') return exitMenu('claude.background-work.2.1.309.txt');
        if (state.screen === 'unknown_menu') return exitMenu('claude.background-work.2.1.309.txt').replace('3. Stay', '3. Something new');
        return fixture(`claude.${state.screen === 'idle' ? 'idle-empty' : 'draft'}.2.1.310${args.includes('-e') ? '.ansi' : ''}.txt`);
      }
      if (args[0] === 'send-keys') {
        state.sent.push([...args]);
        const key = args.at(-1);
        if (key === 'Enter') {
          if (onExit === 'end') state.alive = false;
          if (onExit === 'menu' || onExit === 'menu_stuck') state.screen = 'menu';
          if (onExit === 'unknown_menu') state.screen = 'unknown_menu';
        }
        if (state.screen === 'menu' && key === '1' && onExit === 'menu') state.alive = false;
        if ((state.screen === 'menu' || state.screen === 'unknown_menu') && key === 'Escape' && !options.escapeIgnored) state.screen = 'idle';
      }
      return '';
    },
    servers: async () => [{ name: 'default', socketPath: '/s/default' }],
    processes: async () => state.alive
      ? [{ pid: 100, ppid: 1, comm: 'zsh', args: 'zsh' }, { pid: 101, ppid: 100, comm: 'claude', args: 'claude' }]
      : [{ pid: 100, ppid: 1, comm: 'zsh', args: 'zsh' }],
    paneCommand: async (reported) => reported,
    drivers: () => [driver],
    profiles: async () => [{ id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', label: 'Claude Code', source: 'native', executable: 'claude', args: [] }] as LaunchProfile[],
    sessions: async () => [],
    projects: async () => [],
    permissionMode: async () => 'cli_default',
    ownTmuxNames: async () => new Set(),
  };
  const continueInHestia = vi.fn<AdoptPorts['continueInHestia']>(async () => { state.continued += 1; return { ok: true, sessionId: 'new-session' }; });
  const ports: AdoptPorts = {
    scan,
    resolveServer: async (name) => (name === 'default' ? { name, socketPath: '/s/default' } : null),
    alive: (pid) => pid === 101 && state.alive,
    sleep: async (ms) => { state.clock += ms; await Promise.resolve(); },
    now: () => state.clock,
    continueInHestia,
  };
  return { state, adoptions: createAdoptions(ports), continueInHestia };
}

const request = (overrides: Partial<AdoptRequest> = {}): AdoptRequest => ({
  server: 'default', paneId: '%0', panePid: 100, providerSessionId: ID, exit: 'hestia', projectName: 'typhoon', ...overrides,
} as AdoptRequest);

// Bounded by time, not by turns of the event loop: the move's own waits are
// the fake clock, but what it reads may take real I/O, many more turns on a
// busy or small host.
async function settle(adoptions: ReturnType<typeof createAdoptions>, id: string) {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const status = adoptions.status(id)!;
    if (['done', 'failed', 'cancelled'].includes(status.step)) return status;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('the move never finished');
}

describe('moving a pane into Hestia', () => {
  it('ends the old CLI once with its own exit, waits for it to go, then continues the conversation', async () => {
    const { state, adoptions, continueInHestia } = world();
    const started = await adoptions.start(request());
    const done = await settle(adoptions, started.id);
    expect(done).toMatchObject({ step: 'done', sessionId: 'new-session', error: null });
    expect(state.sent).toEqual([['send-keys', '-t', '%0', '-l', '/exit'], ['send-keys', '-t', '%0', 'Enter']]);
    expect(continueInHestia).toHaveBeenCalledOnce();
    expect(continueInHestia.mock.calls[0]![0]).toMatchObject({ ref: { providerSessionId: ID }, project: { projectName: 'typhoon' } });
  });

  it('never types into an input box that holds text, nor into a CLI that isn\'t idle', async () => {
    const draft = world({ screen: 'draft' });
    await expect(draft.adoptions.start(request())).rejects.toMatchObject({ code: 'adopt_input_not_empty' });
    expect(draft.state.sent).toEqual([]);
  });

  it('opens nothing when the old CLI doesn\'t end', async () => {
    const { state, adoptions, continueInHestia } = world({ exits: false });
    const started = await adoptions.start(request());
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'failed', sessionId: null, error: { code: 'adopt_exit_timeout' } });
    expect(continueInHestia).not.toHaveBeenCalled();
    // The exit was sent once, never again.
    expect(state.sent).toHaveLength(2);
  });

  it('waits for the user to end it, sending nothing, and can be cancelled', async () => {
    const { state, adoptions, continueInHestia } = world();
    const started = await adoptions.start(request({ exit: 'user', }));
    expect(started.step).toBe('waiting_user');
    adoptions.cancel(started.id);
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'cancelled' });
    expect(state.sent).toEqual([]);
    expect(continueInHestia).not.toHaveBeenCalled();
  });

  it('a user-ended CLI goes on as soon as its process is gone', async () => {
    const { state, adoptions } = world({ screen: 'draft' });
    const started = await adoptions.start(request({ exit: 'user' }));
    state.alive = false;
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'done' });
    expect(state.sent).toEqual([]);
  });

  it('waits while another process still holds the conversation, and gives up without opening it', async () => {
    const released = world({ held: (call) => (call < 3 ? 'other' : 'none') });
    const a = await released.adoptions.start(request());
    expect(await settle(released.adoptions, a.id)).toMatchObject({ step: 'done' });
    expect(released.state.heldCalls).toBe(4);

    const held = world({ held: () => 'other' });
    const b = await held.adoptions.start(request());
    expect(await settle(held.adoptions, b.id)).toMatchObject({ step: 'failed', error: { code: 'adopt_conversation_held' } });
    expect(held.state.clock).toBeGreaterThanOrEqual(90_000);
    expect(held.continueInHestia).not.toHaveBeenCalled();
  });

  it('refuses a second move of the same pane, another conversation, or a pane that changed', async () => {
    const { adoptions } = world({ exits: false });
    await adoptions.start(request({ exit: 'user' }));
    await expect(adoptions.start(request())).rejects.toMatchObject({ code: 'adopt_in_progress' });
    const other = world();
    await expect(other.adoptions.start(request({ providerSessionId: '1c5d1a7f-599d-4126-ab55-4c2f69f62866' }))).rejects.toMatchObject({ code: 'adopt_conversation_unknown' });
    await expect(other.adoptions.start(request({ panePid: 999 }))).rejects.toMatchObject({ code: 'adopt_pane_changed' });
    await expect(other.adoptions.start(request({ server: 'nope' }))).rejects.toMatchObject({ code: 'adopt_pane_changed' });
  });

  it('goes on through a holder the resume goes through (a daemon), and tells Hestia to attach to it', async () => {
    const { adoptions, continueInHestia } = world({ held: () => 'daemon', strategy: { resumeLaunch: (holder) => (holder === 'daemon' ? 'daemon' : 'embedded') } });
    const started = await adoptions.start(request());
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'done' });
    expect(continueInHestia.mock.calls[0]![0]).toMatchObject({ attach: 'daemon' });
    // A daemon it can't go through has to let go first.
    const own = world({ held: () => 'daemon', strategy: { resumeLaunch: () => 'embedded', releaseCheck: { timeoutMs: 10_000, holder: async () => 'daemon' } } });
    const b = await own.adoptions.start(request());
    expect(await settle(own.adoptions, b.id)).toMatchObject({ step: 'failed', error: { code: 'adopt_conversation_held' } });
    expect(own.state.clock).toBeGreaterThanOrEqual(10_000);
  });

  it('sends the key or text the strategy\'s exit plan names, and nothing when it says the user ends it', async () => {
    const key = world({ strategy: { exitPlan: () => ({ by: 'key', key: 'C-c' }) } });
    const a = await key.adoptions.start(request());
    key.state.alive = true;
    // C-c alone ends nothing in the fake, so it times out: but what was sent is the key.
    await settle(key.adoptions, a.id);
    expect(key.state.sent).toEqual([['send-keys', '-t', '%0', 'C-c']]);
    const user = world({ strategy: { exitPlan: () => ({ by: 'user' }) } });
    await expect(user.adoptions.start(request())).rejects.toMatchObject({ code: 'adopt_not_ready' });
    expect(user.state.sent).toEqual([]);
  });

  it('refuses up front to stop background work the user didn\'t agree to stop, sending nothing', async () => {
    const { adoptions, state } = world({ background: true, onExit: 'menu' });
    await expect(adoptions.start(request())).rejects.toMatchObject({ code: 'adopt_background_work', params: { cli: 'Claude Code', count: '1' } });
    expect(state.sent).toEqual([]);
    // Ending it themselves is still theirs to do.
    const user = world({ background: true });
    const started = await user.adoptions.start(request({ exit: 'user' }));
    expect(started.step).toBe('waiting_user');
  });

  it('answers the background-work question with "Exit and stop tasks" (its digit, once) when the user asked for it', async () => {
    const { adoptions, state, continueInHestia } = world({ background: true, onExit: 'menu' });
    const started = await adoptions.start(request({ stopBackgroundWork: true }));
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'done' });
    expect(state.sent).toEqual([['send-keys', '-t', '%0', '-l', '/exit'], ['send-keys', '-t', '%0', 'Enter'], ['send-keys', '-t', '%0', '-l', '1']]);
    expect(continueInHestia).toHaveBeenCalledOnce();
  });

  it('meeting the question it wasn\'t told of: leaves it with Esc, the CLI back at its input box, and says why', async () => {
    const { adoptions, state, continueInHestia } = world({ onExit: 'menu' });
    const started = await adoptions.start(request());
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'failed', error: { code: 'adopt_background_work' } });
    expect(state.sent.at(-1)).toEqual(['send-keys', '-t', '%0', 'Escape']);
    expect(state.screen).toBe('idle');
    expect(state.alive).toBe(true);
    expect(continueInHestia).not.toHaveBeenCalled();
  });

  it('an option it doesn\'t know: Esc, never a digit, even with consent', async () => {
    const { adoptions, state } = world({ background: true, onExit: 'unknown_menu' });
    const started = await adoptions.start(request({ stopBackgroundWork: true }));
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'failed', error: { code: 'adopt_exit_menu_unknown' } });
    expect(state.sent.some((args) => /^\d$/.test(args.at(-1)!))).toBe(false);
    expect(state.sent.at(-1)).toEqual(['send-keys', '-t', '%0', 'Escape']);
    expect(state.screen).toBe('idle');
  });

  it('still asking after its answer: Esc, and fails', async () => {
    const { adoptions, state } = world({ background: true, onExit: 'menu_stuck' });
    const started = await adoptions.start(request({ stopBackgroundWork: true }));
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'failed', error: { code: 'adopt_exit_menu_unknown' } });
    expect(state.sent.map((args) => args.at(-1))).toEqual(['/exit', 'Enter', '1', 'Escape']);
    expect(state.screen).toBe('idle');
  });

  it('a CLI that won\'t come back to its input box after Esc is reported, not left silently', async () => {
    const { adoptions, state } = world({ onExit: 'unknown_menu', escapeIgnored: true });
    const started = await adoptions.start(request());
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'failed', error: { code: 'adopt_pane_not_restored' } });
    expect(state.sent.filter((args) => args.at(-1) === 'Escape')).toHaveLength(1);
  });

  it('reports a resume that Hestia refused, with the session it opened', async () => {
    const { adoptions, continueInHestia } = world();
    continueInHestia.mockResolvedValueOnce({ ok: false, sessionId: 's2', code: 'resume_transcript_missing', message: 'gone' });
    const started = await adoptions.start(request());
    expect(await settle(adoptions, started.id)).toMatchObject({ step: 'failed', sessionId: 's2', error: { code: 'resume_transcript_missing' } });
  });
});
