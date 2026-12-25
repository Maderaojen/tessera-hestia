import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeCodeRuntime } from '../../src/runtimes/claude-code.js';
import { codexCliRuntime } from '../../src/runtimes/codex-cli.js';
import { TERMINAL_CLI_HOLD_MS, TERMINAL_CLI_LOG, createTerminalCliWatch, driverFor, type TerminalCliPorts } from '../../src/terminal/cli-conversation.js';
import type { LaunchProfile } from '../../src/runtimes/launch-profile.js';
import type { MoveInStrategy, OutsideIdentity, RuntimeDriver } from '../../src/runtimes/types.js';
import type { ManagedSession } from '../../src/records/types.js';

// A CLI started in a terminal session becomes its conversation (ADR 0080):
// only once its screen has stayed up and it has begun a conversation, only
// for sure, once; a failure leaves the terminal as it was.

const ID = '60b0002e-474c-4264-9609-b462b98b465b';
const FILE = '/h/projects/-w-p/60b0002e-474c-4264-9609-b462b98b465b.jsonl';
const PROFILE = { id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', source: 'native', home: '/h', conversationRoot: '/h/projects', args: [], delegate: { kind: 'native', executable: 'claude' } } as unknown as LaunchProfile;
const RESOLVED: OutsideIdentity & { version: string | null } = {
  status: 'resolved', conversation: { providerSessionId: ID, file: FILE, profileId: 'native:claude' }, cwd: '/w/p', evidence: 'pid_file', version: '2.1.325',
};

function driver(findConversation = vi.fn(async () => RESOLVED), overrides: Partial<RuntimeDriver> = {}): RuntimeDriver {
  const moveIn = { ...(claudeCodeRuntime.moveIn as Extract<MoveInStrategy, { kind: 'resume' }>), findConversation };
  return {
    ...claudeCodeRuntime,
    moveIn,
    nativeLocations: () => ({ home: '/h', conversationRoot: '/h/projects' }),
    parseTurns: vi.fn(async () => [{ user: { text: 'hi', at: '2026-11-15T14:13:00.000Z' }, assistant: { text: 'hi', at: '2026-11-15T14:13:01.000Z' } }]) as never,
    ...overrides,
  } as RuntimeDriver;
}

function setup(options: { driver?: RuntimeDriver; pid?: number | null; bytes?: number; become?: TerminalCliPorts['become'] } = {}) {
  let clock = 1_000_000;
  const cli = options.driver ?? driver();
  const ports: TerminalCliPorts = {
    drivers: () => [cli],
    profiles: async () => [PROFILE],
    runtimePid: vi.fn(async () => (options.pid === undefined ? 4242 : options.pid)),
    paneId: async () => '%0',
    processArgs: async () => 'claude --model haiku',
    transcriptBytes: vi.fn(async () => options.bytes ?? 1200),
    become: options.become ?? vi.fn(async (sessionId) => ({ id: sessionId }) as ManagedSession),
    record: vi.fn(async () => undefined),
    now: () => clock,
  };
  const watch = createTerminalCliWatch(ports);
  return { ports, watch, cli, advance: (ms: number) => { clock += ms; } };
}

const session = (overrides: Partial<ManagedSession> = {}) => ({
  id: 's1', tmuxName: 'hestia-s1', status: 'idle', sessionKind: 'terminal', cwd: '/w/p', terminalCommand: 'claude', ...overrides,
}) as ManagedSession;

afterEach(() => vi.restoreAllMocks());

describe('a CLI started in a terminal session', () => {
  it('becomes its conversation once the same CLI has stayed up and its transcript has begun', async () => {
    const { watch, ports, advance, cli } = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await watch.check(session())).toBe(false); // first seen
    advance(TERMINAL_CLI_HOLD_MS - 1);
    expect(await watch.check(session())).toBe(false); // not yet held long enough
    expect(ports.become).not.toHaveBeenCalled();
    advance(1);
    expect(await watch.check(session())).toBe(true);
    expect(ports.become).toHaveBeenCalledWith('s1', expect.objectContaining({
      provider: 'claude', runtimeId: 'claude-code', providerSessionId: ID, transcriptFile: FILE,
      turns: [expect.objectContaining({ user: expect.objectContaining({ text: 'hi' }) })],
    }));
    // Started by the user: no permission mode of Hestia's put on it.
    expect(vi.mocked(ports.become).mock.calls[0]![1].launchProfile).not.toHaveProperty('permissionMode');
    expect(ports.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'terminal_cli_conversation', result: 'ok' }));
    expect(cli.moveIn).toMatchObject({ kind: 'resume' });
  });

  it('a plain codex, whose thread the app-server daemon holds, is resumed through the daemon later', async () => {
    const THREAD = '01a1dfd6-661f-7190-9fe1-62d5c6627340';
    const held: OutsideIdentity & { version: string | null } = {
      status: 'resolved', conversation: { providerSessionId: THREAD, file: '/c/sessions/r.jsonl', profileId: 'native:codex' }, cwd: '/w/p', evidence: 'daemon_thread_lock', heldBy: 'daemon', version: '0.167.0',
    };
    const strategy = codexCliRuntime.moveIn as Extract<MoveInStrategy, { kind: 'resume' }>;
    const cli = {
      ...codexCliRuntime,
      moveIn: { ...strategy, findConversation: vi.fn(async () => held) },
      nativeLocations: () => ({ home: '/c', conversationRoot: '/c/sessions' }),
      parseTurns: vi.fn(async () => []) as never,
    } as RuntimeDriver;
    const { watch, ports, advance } = setup({ driver: cli });
    ports.profiles = async () => [{ ...PROFILE, id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', home: '/c', conversationRoot: '/c/sessions', delegate: { kind: 'native', executable: 'codex' } } as unknown as LaunchProfile];
    const terminal = session({ terminalCommand: 'codex' });
    await watch.check(terminal);
    advance(TERMINAL_CLI_HOLD_MS);
    expect(await watch.check(terminal)).toBe(true);
    expect(vi.mocked(ports.become).mock.calls[0]![1]).toMatchObject({ provider: 'codex', providerSessionId: THREAD, launchProfile: { attach: 'daemon' } });
  });

  it('does not turn for a CLI gone at once (claude --version): another process each time, or none', async () => {
    const { watch, ports, advance } = setup();
    let pid = 100;
    vi.mocked(ports.runtimePid).mockImplementation(async () => (pid += 1));
    for (let i = 0; i < 4; i += 1) {
      expect(await watch.check(session())).toBe(false);
      advance(TERMINAL_CLI_HOLD_MS);
    }
    vi.mocked(ports.runtimePid).mockResolvedValue(null);
    expect(await watch.check(session())).toBe(false);
    expect(ports.become).not.toHaveBeenCalled();
  });

  it('does not turn before the conversation has begun: an empty transcript, or only a guess at which', async () => {
    const empty = setup({ bytes: 0 });
    await empty.watch.check(session());
    empty.advance(TERMINAL_CLI_HOLD_MS);
    expect(await empty.watch.check(session())).toBe(false);
    expect(empty.ports.become).not.toHaveBeenCalled();

    // claude -p's pid file isn't taken as a screen (claude-outside.ts), and a
    // version outside the verified ones gives candidates: neither turns.
    const guessed = setup({ driver: driver(vi.fn(async () => ({ status: 'candidates' as const, candidates: [RESOLVED.conversation], reason: 'version_unverified', version: '9.9.9' }))) });
    await guessed.watch.check(session());
    guessed.advance(TERMINAL_CLI_HOLD_MS);
    expect(await guessed.watch.check(session())).toBe(false);
    expect(guessed.ports.become).not.toHaveBeenCalled();
  });

  it('leaves a CLI that can only open anew (Agy), a shell, and a conversation session alone', async () => {
    const agy = setup({ driver: driver(undefined, { moveIn: { kind: 'open_here_only', reason: 'x' } }) });
    expect(await agy.watch.check(session())).toBe(false);
    expect(agy.ports.runtimePid).not.toHaveBeenCalled();
    const shell = setup();
    expect(await shell.watch.check(session({ terminalCommand: 'zsh' }))).toBe(false);
    expect(await shell.watch.check(session({ sessionKind: undefined }))).toBe(false);
    expect(await shell.watch.check(session({ status: 'dead' }))).toBe(false);
    expect(shell.ports.runtimePid).not.toHaveBeenCalled();
  });

  it('on a failure stays a terminal, logs it once, and tries again only for another CLI process', async () => {
    const become = vi.fn(async () => { throw new TypeError('disk'); });
    const { watch, ports, advance } = setup({ become });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    expect(await watch.check(session())).toBe(false);
    advance(TERMINAL_CLI_HOLD_MS);
    expect(await watch.check(session())).toBe(false);
    expect(become).toHaveBeenCalledTimes(1);
    expect(ports.record).toHaveBeenCalledTimes(1);
    expect(ports.record).toHaveBeenCalledWith(expect.objectContaining({ result: 'terminal_cli_conversation_failed', detail: expect.objectContaining({ code: 'conversation_write_failed' }) }));
    // The CLI started again: another process, another try.
    vi.mocked(ports.runtimePid).mockResolvedValue(5151);
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    await watch.check(session());
    expect(become).toHaveBeenCalledTimes(2);
  });

  it('a transcript that can\'t be read fails with its own code, not the error\'s name', async () => {
    const { watch, ports, advance } = setup({ driver: driver(undefined, { parseTurns: vi.fn(async () => { throw new SyntaxError('bad line'); }) as never }) });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    expect(await watch.check(session())).toBe(false);
    expect(ports.become).not.toHaveBeenCalled();
    expect(ports.record).toHaveBeenCalledWith(expect.objectContaining({ result: 'terminal_cli_conversation_failed', detail: expect.objectContaining({ code: 'transcript_unreadable' }) }));
  });

  it('an adapter that throws is told nothing, as when it finds nothing, and said once per CLI process', async () => {
    const findConversation = vi.fn(async (): Promise<typeof RESOLVED> => { throw new Error('format changed'); });
    const { watch, ports, advance } = setup({ driver: driver(findConversation) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await watch.check(session());
    for (let i = 0; i < 3; i += 1) {
      advance(TERMINAL_CLI_HOLD_MS);
      expect(await watch.check(session())).toBe(false);
    }
    expect(findConversation).toHaveBeenCalledTimes(3);
    expect(ports.become).not.toHaveBeenCalled();
    const said = () => warn.mock.calls.filter(([line]) => String(line).includes(TERMINAL_CLI_LOG.identifyFailed));
    expect(said()).toHaveLength(1);
    // Another process: said again.
    vi.mocked(ports.runtimePid).mockResolvedValue(5151);
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    await watch.check(session());
    expect(said()).toHaveLength(2);
  });

  it('arguments that can\'t be read: the adapter is asked without them, and that is said', async () => {
    const findConversation = vi.fn(async () => RESOLVED);
    const { watch, ports, advance } = setup({ driver: driver(findConversation) });
    ports.processArgs = async () => { throw new Error('ps failed'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    expect(await watch.check(session())).toBe(true);
    expect(findConversation).toHaveBeenCalledWith(expect.objectContaining({ args: '' }));
    expect(warn.mock.calls.some(([line]) => String(line).includes(TERMINAL_CLI_LOG.argsFailed))).toBe(true);
  });

  it('an event that can\'t be written doesn\'t stop the turn, and is said', async () => {
    const { watch, ports, advance } = setup();
    vi.mocked(ports.record).mockRejectedValue(new Error('disk full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    expect(await watch.check(session())).toBe(true);
    expect(warn.mock.calls.some(([line]) => String(line).includes(TERMINAL_CLI_LOG.recordFailed))).toBe(true);
  });

  it('knows a CLI by its program or wrapper', () => {
    expect(driverFor([claudeCodeRuntime], 'claude')?.runtimeId).toBe('claude-code');
    expect(driverFor([claudeCodeRuntime], 'vim')).toBeNull();
    expect(driverFor([claudeCodeRuntime], null)).toBeNull();
  });
});

describe('when it can\'t be told which conversation (stage 4: picking it)', () => {
  const OLD = { providerSessionId: '0d9c3b1a-0000-4000-8000-000000000001', file: '/h/projects/-w-p/old.jsonl', profileId: 'native:claude' };
  const guess = (extra: Partial<Extract<OutsideIdentity, { status: 'candidates' }>> = {}): OutsideIdentity & { version: string | null } => ({
    status: 'candidates', candidates: [RESOLVED.conversation as never, OLD], reason: 'no_pid_file', version: null, ...extra,
  });
  const described = (_driver: RuntimeDriver, ref: { providerSessionId: string }) => Promise.resolve({ providerSessionId: ref.providerSessionId, title: `t-${ref.providerSessionId.slice(0, 4)}`, lastUserMessage: null, updatedAt: null });

  function withMarks(identity: () => OutsideIdentity & { version: string | null }) {
    const marks: boolean[] = [];
    const ctx = setup({ driver: driver(vi.fn(async () => identity())) });
    ctx.ports.markUnresolved = vi.fn(async (_id, unresolved) => { marks.push(unresolved); });
    ctx.ports.describe = described as never;
    return { ...ctx, marks, watch: createTerminalCliWatch(ctx.ports) };
  }

  it('says so once the CLI has stayed up with only a guess, and not while nothing was sent to it yet', async () => {
    let identity = guess({ candidates: [], reason: 'pid_file_without_transcript', notStarted: true });
    const { watch, advance, marks } = withMarks(() => identity);
    await watch.check(session());
    advance(TERMINAL_CLI_HOLD_MS);
    await watch.check(session());
    expect(marks).toEqual([]); // not begun: it turns by itself once something is sent
    identity = guess();
    await watch.check(session());
    expect(marks).toEqual([true]);
    // Already said: not written again.
    await watch.check(session({ terminalCliUnresolved: true }));
    expect(marks).toEqual([true]);
    // The CLI gone back to the shell: no longer.
    await watch.check(session({ terminalCliUnresolved: true, terminalCommand: 'zsh' }));
    expect(marks).toEqual([true, false]);
  });

  it('lists what the CLI may hold, and says when nothing was sent to it yet', async () => {
    let identity = guess();
    const { watch } = withMarks(() => identity);
    expect(await watch.candidates(session())).toEqual({
      runtimeId: 'claude-code', notStarted: false,
      conversations: [expect.objectContaining({ providerSessionId: ID }), expect.objectContaining({ providerSessionId: OLD.providerSessionId })],
    });
    identity = guess({ candidates: [], notStarted: true });
    expect(await watch.candidates(session())).toMatchObject({ conversations: [], notStarted: true });
    expect(await watch.candidates(session({ terminalCommand: 'vim' }))).toEqual({ refused: 'terminal_no_cli' });
    expect(await watch.candidates(session({ sessionKind: 'conversation' }))).toEqual({ refused: 'not_terminal_session' });
  });

  it('turns into the one picked the same way, only if it is one of them and has begun', async () => {
    const { watch, ports } = withMarks(() => guess());
    expect(await watch.becomeChosen(session(), 'ffffffff-0000-4000-8000-000000000000')).toEqual({ ok: false, refused: 'terminal_conversation_unknown' });
    vi.mocked(ports.transcriptBytes).mockResolvedValueOnce(0);
    expect(await watch.becomeChosen(session(), OLD.providerSessionId)).toEqual({ ok: false, refused: 'terminal_conversation_empty' });
    expect(ports.become).not.toHaveBeenCalled();
    expect(await watch.becomeChosen(session(), OLD.providerSessionId.toUpperCase())).toEqual({ ok: true });
    // Nothing sent to the CLI yet: an older one listed isn't it.
    const fresh = withMarks(() => guess({ notStarted: true }));
    expect(await fresh.watch.becomeChosen(session(), OLD.providerSessionId)).toEqual({ ok: false, refused: 'terminal_conversation_empty' });
    expect(fresh.ports.become).not.toHaveBeenCalled();
    expect(ports.become).toHaveBeenCalledWith('s1', expect.objectContaining({ providerSessionId: OLD.providerSessionId, transcriptFile: OLD.file, runtimeId: 'claude-code' }));
    expect(vi.mocked(ports.become).mock.calls[0]![1].launchProfile).not.toHaveProperty('attach');
    expect(ports.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'terminal_cli_conversation', result: 'ok', detail: expect.objectContaining({ chosen: true }) }));
  });

  it('a pick that fails to turn leaves the terminal as it was, with its error code', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = setup({ become: vi.fn(async () => { throw new Error('disk'); }) });
    failing.ports.describe = described as never;
    const ctx = { ...failing, watch: createTerminalCliWatch(failing.ports) };
    expect(await ctx.watch.becomeChosen(session(), ID)).toEqual({ ok: false, refused: 'terminal_cli_conversation_failed' });
    expect(ctx.ports.record).toHaveBeenCalledWith(expect.objectContaining({ result: 'terminal_cli_conversation_failed' }));
    // Gone meanwhile (no longer a running terminal session): nothing turned.
    const gone = setup({ become: vi.fn(async () => null) });
    expect(await createTerminalCliWatch(gone.ports).becomeChosen(session(), ID)).toEqual({ ok: false, refused: 'not_terminal_session' });
  });

  it('a pick the CLI\'s daemon holds is resumed through it later (Codex)', async () => {
    const THREAD = '01a1e05c-bd2b-72c1-82f2-c3c096d4fe51';
    const strategy = codexCliRuntime.moveIn as Extract<MoveInStrategy, { kind: 'resume' }>;
    const holder = vi.fn(async () => 'daemon' as const);
    const codex = {
      ...codexCliRuntime,
      moveIn: { ...strategy, releaseCheck: { ...strategy.releaseCheck, holder }, findConversation: vi.fn(async () => ({ status: 'candidates', candidates: [{ providerSessionId: THREAD, file: '/c/r.jsonl', profileId: 'native:codex' }], reason: 'no_thread_lock', version: '0.169.0' })) },
      nativeLocations: () => ({ home: '/c', conversationRoot: '/c/sessions' }),
      parseTurns: vi.fn(async () => []) as never,
    } as unknown as RuntimeDriver;
    const ctx = setup({ driver: codex });
    ctx.ports.profiles = async () => [{ ...PROFILE, id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', home: '/c', conversationRoot: '/c/sessions', delegate: { kind: 'native', executable: 'codex' } } as unknown as LaunchProfile];
    const watch = createTerminalCliWatch(ctx.ports);
    expect(await watch.becomeChosen(session({ terminalCommand: 'codex' }), THREAD)).toEqual({ ok: true });
    expect(holder).toHaveBeenCalledWith(expect.objectContaining({ providerSessionId: THREAD, exceptPid: 4242 }));
    expect(vi.mocked(ctx.ports.become).mock.calls[0]![1].launchProfile).toMatchObject({ attach: 'daemon' });
  });
});

