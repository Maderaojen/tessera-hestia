import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

// A terminal session's foreground program (terminal/command.ts): read off
// tmux, written only when it changes, only for terminal sessions.

vi.mock('../../src/multiplexer/index.js', () => ({ foregroundCommand: vi.fn(async () => 'zsh') }));
vi.mock('../../src/registry/index.js', () => ({ updateSession: vi.fn(async () => undefined) }));

const multiplexer = await import('../../src/multiplexer/index.js');
const registry = await import('../../src/registry/index.js');
const { refreshTerminalCommand } = await import('../../src/terminal/command.js');

const session = (overrides: Partial<ManagedSession>) => ({ id: 's1', tmuxName: 'hestia-s1', status: 'idle', sessionKind: 'terminal', ...overrides }) as ManagedSession;

afterEach(() => vi.clearAllMocks());

describe('refreshTerminalCommand', () => {
  it('records the program when it changed', async () => {
    vi.mocked(multiplexer.foregroundCommand).mockResolvedValueOnce('vim');
    await refreshTerminalCommand(session({ terminalCommand: 'zsh' }));
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { terminalCommand: 'vim' });
  });

  it('writes nothing when it is the same', async () => {
    await refreshTerminalCommand(session({ terminalCommand: 'zsh' }));
    expect(registry.updateSession).not.toHaveBeenCalled();
  });

  it('clears it once the tmux is gone, without asking tmux', async () => {
    await refreshTerminalCommand(session({ status: 'dead', terminalCommand: 'zsh' }));
    expect(multiplexer.foregroundCommand).not.toHaveBeenCalled();
    expect(registry.updateSession).toHaveBeenCalledWith('s1', { terminalCommand: null });
  });

  it('leaves a conversation session alone', async () => {
    await refreshTerminalCommand(session({ sessionKind: undefined }));
    expect(multiplexer.foregroundCommand).not.toHaveBeenCalled();
    expect(registry.updateSession).not.toHaveBeenCalled();
  });
});
