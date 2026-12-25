import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

// Whether a terminal session's pane asks for a password (terminal/secret.ts):
// echo off and line editing on, read from the pane's tty with real
// `stty -a` output (test/fixtures/tty-modes, 2026-11-05): `darwin-*` by
// `stty -f <pane_tty> -a` on macOS 26.7 against an isolated tmux pane of
// zsh (its prompt, `read -s`, vim, sudo's prompt); `linux-*` by `script -qc
// '…; stty -a' /dev/null` on Ubuntu, GNU coreutils 9.4.

vi.mock('../../src/multiplexer/index.js', () => ({ terminalDevice: vi.fn(async () => '/dev/ttys004') }));
vi.mock('../../src/registry/index.js', () => ({ updateSession: vi.fn(async () => undefined) }));
vi.mock('../../src/streams/pane-stream.js', () => ({ watching: vi.fn(() => true) }));

const fixture = (name: string) => readFileSync(new URL(`../fixtures/tty-modes/${name}.txt`, import.meta.url), 'utf8');
let sttyOutput: string | null = fixture('darwin-sudo');
const read = vi.fn(async () => sttyOutput);
vi.mock('../../src/host-platform/index.js', () => ({ hostPlatform: () => ({ terminals: { read } }) }));

const multiplexer = await import('../../src/multiplexer/index.js');
const registry = await import('../../src/registry/index.js');
const paneStream = await import('../../src/streams/pane-stream.js');
const { isAskingForSecret, parseTtyModes, refreshTerminalSecret } = await import('../../src/terminal/secret.js');
const { createDarwinPlatform, createLinuxPlatform } = await vi.importActual<typeof import('../../src/host-platform/index.js')>('../../src/host-platform/index.js');

const session = (overrides: Partial<ManagedSession>) => ({ id: 's1', tmuxName: 'hestia-s1', status: 'idle', sessionKind: 'terminal', ...overrides }) as ManagedSession;

afterEach(() => {
  vi.clearAllMocks();
  sttyOutput = fixture('darwin-sudo');
});

describe('parseTtyModes and the rule', () => {
  it.each([
    ['darwin-sudo', { echo: false, icanon: true }, true],
    ['darwin-read-s', { echo: false, icanon: true }, true],
    ['darwin-shell-prompt', { echo: false, icanon: false }, false],
    ['darwin-vim', { echo: false, icanon: false }, false],
    ['linux-cooked', { echo: true, icanon: true }, false],
    ['linux-echo-off', { echo: false, icanon: true }, true],
    ['linux-raw', { echo: false, icanon: false }, false],
  ])('%s', (name, modes, asking) => {
    expect(parseTtyModes(fixture(name))).toEqual(modes);
    expect(isAskingForSecret(parseTtyModes(fixture(name)))).toBe(asking);
  });

  it('does not take echoe or echok for echo, and gives up without both flags', () => {
    expect(parseTtyModes('lflags: icanon echoe echok')).toBeNull();
    expect(parseTtyModes('')).toBeNull();
    expect(isAskingForSecret(null)).toBe(false);
  });
});

describe('the platforms read the tty with their own stty', () => {
  it.each([
    ['darwin', createDarwinPlatform, '-f'],
    ['linux', createLinuxPlatform, '-F'],
  ] as const)('%s', async (_name, create, flag) => {
    const run = vi.fn(async () => 'lflags: icanon -echo');
    await expect(create({ run }).terminals.read('/dev/pts/3')).resolves.toBe('lflags: icanon -echo');
    expect(run).toHaveBeenCalledWith('stty', [flag, '/dev/pts/3', '-a'], expect.objectContaining({ env: { LC_ALL: 'C' } }));
    // Only a device path is passed on; a failure reads as unknown.
    await expect(create({ run }).terminals.read('-a; rm')).resolves.toBeNull();
    await expect(create({ run }).terminals.read('/dev/../etc/passwd')).resolves.toBeNull();
    run.mockRejectedValueOnce(new Error('gone'));
    await expect(create({ run }).terminals.read('/dev/pts/3')).resolves.toBeNull();
  });
});

describe('refreshTerminalSecret', () => {
  it('records when the pane starts asking, and when it stops', async () => {
    await refreshTerminalSecret(session({}));
    expect(read).toHaveBeenCalledWith('/dev/ttys004');
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { terminalSecret: true });
    sttyOutput = fixture('darwin-shell-prompt');
    await refreshTerminalSecret(session({ terminalSecret: true }));
    expect(registry.updateSession).toHaveBeenLastCalledWith('s1', { terminalSecret: false });
  });

  it('writes nothing when it is the same', async () => {
    await refreshTerminalSecret(session({ terminalSecret: true }));
    sttyOutput = fixture('darwin-vim');
    await refreshTerminalSecret(session({}));
    expect(registry.updateSession).not.toHaveBeenCalled();
  });

  it('reads nothing while nobody watches the pane', async () => {
    vi.mocked(paneStream.watching).mockReturnValueOnce(false);
    await refreshTerminalSecret(session({}));
    expect(multiplexer.terminalDevice).not.toHaveBeenCalled();
    expect(registry.updateSession).not.toHaveBeenCalled();
  });

  it('takes no tty or an unreadable one as not asking', async () => {
    vi.mocked(multiplexer.terminalDevice).mockResolvedValueOnce(null);
    await refreshTerminalSecret(session({ terminalSecret: true }));
    expect(registry.updateSession).toHaveBeenLastCalledWith('s1', { terminalSecret: false });
    sttyOutput = null;
    await refreshTerminalSecret(session({ terminalSecret: true }));
    expect(registry.updateSession).toHaveBeenCalledTimes(2);
  });

  it('clears it once the tmux is gone, and leaves a conversation session alone', async () => {
    await refreshTerminalSecret(session({ status: 'dead', terminalSecret: true }));
    expect(multiplexer.terminalDevice).not.toHaveBeenCalled();
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { terminalSecret: false });
    vi.clearAllMocks();
    await refreshTerminalSecret(session({ sessionKind: undefined }));
    expect(multiplexer.terminalDevice).not.toHaveBeenCalled();
    expect(registry.updateSession).not.toHaveBeenCalled();
  });
});
