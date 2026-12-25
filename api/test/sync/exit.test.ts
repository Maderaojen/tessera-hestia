import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeDriver } from '../../src/runtimes/types.js';
import type { ManagedSession } from '../../src/records/types.js';

// Asking the running CLI to exit: its exit is typed into an empty box only.
const pane = vi.hoisted(() => ({ box: '' as string | null, typed: [] as string[], clears: true }));
vi.mock('../../src/multiplexer/index.js', () => ({ sendKey: vi.fn(async (_name: string, key: string) => { pane.typed.push(`<${key}>`); }) }));
vi.mock('../../src/sync/paneScroll.js', () => ({ returnToBottom: vi.fn(async () => {}), captureAtBottom: vi.fn(async () => '') }));
vi.mock('../../src/sync/input.js', () => ({ sendRuntimeText: vi.fn(async (_name: string, _runtime: unknown, text: string) => { pane.typed.push(`${pane.box ?? ''}${text}`); }) }));
vi.mock('../../src/sync/inputBox.js', () => ({
  readsInputBox: (runtime: RuntimeDriver) => !!runtime.inputBox,
  readInputBox: vi.fn(async () => pane.box),
  clearInputBox: vi.fn(async () => { if (pane.clears) pane.box = ''; return pane.clears; }),
}));
const settle = vi.hoisted(() => ({ clearInputBoxBeforeTyping: vi.fn() }));
vi.mock('../../src/sync/cancelledSend.js', () => settle);
const { requestRuntimeExit } = await import('../../src/sync/exit.js');

const runtime = { buildExitPlan: () => ({ status: 'supported', kind: 'text', text: '/exit' }), interruptReply: 'Escape', inputBox: {} } as unknown as RuntimeDriver;
const session = { id: 's1' } as ManagedSession;

beforeEach(() => {
  Object.assign(pane, { box: '', typed: [], clears: true });
  settle.clearInputBoxBeforeTyping.mockReset().mockResolvedValue({ ok: true });
});

describe('requestRuntimeExit', () => {
  it('a send the interrupt put back in the box is settled as taken back, and the exit goes in alone', async () => {
    pane.box = 'my words';
    settle.clearInputBoxBeforeTyping.mockImplementation(async () => { pane.box = ''; return { ok: true }; });
    await requestRuntimeExit('t', runtime, 'replying', session);
    expect(settle.clearInputBoxBeforeTyping).toHaveBeenCalledExactlyOnceWith(session, runtime);
    expect(pane.typed).toEqual(['<Escape>', '/exit']);
  });

  it('anything else typed there is emptied first', async () => {
    pane.box = 'half a line';
    settle.clearInputBoxBeforeTyping.mockResolvedValue({ ok: false });
    await requestRuntimeExit('t', runtime, 'idle', session);
    expect(pane.typed).toEqual(['/exit']);
  });

  it('a box that can\'t be emptied: nothing is typed, and it says so', async () => {
    Object.assign(pane, { box: 'stuck', clears: false });
    await expect(requestRuntimeExit('t', runtime, 'idle', session)).rejects.toThrow('could not be emptied');
    expect(pane.typed).toEqual([]);
  });

  it('a box that can\'t be read is typed into as before', async () => {
    pane.box = null;
    await requestRuntimeExit('t', runtime, 'idle');
    expect(pane.typed).toEqual(['/exit']);
  });
});
