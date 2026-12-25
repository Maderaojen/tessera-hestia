import { beforeEach, describe, expect, it, vi } from 'vitest';

const submitText = vi.fn(async (..._args: unknown[]) => {});
const submitPasted = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../../src/multiplexer/index.js', () => ({
  submitText: (...args: unknown[]) => submitText(...args),
  submitPasted: (...args: unknown[]) => submitPasted(...args),
}));

const { sendRuntimeText, stopKeyFor } = await import('../../src/sync/input.js');
const { claudeCodeRuntime } = await import('../../src/runtimes/claude-code.js');
const { codexCliRuntime } = await import('../../src/runtimes/codex-cli.js');
const { agyRuntime } = await import('../../src/runtimes/agy.js');

beforeEach(() => { submitText.mockClear(); submitPasted.mockClear(); });

describe('sendRuntimeText', () => {
  it("puts a space after a last @word for a CLI whose file list would take the Enter (Codex, Agy), not for Claude Code", async () => {
    await sendRuntimeText('t', agyRuntime, '看一下 @a.ts');
    await sendRuntimeText('t', agyRuntime, '寄到 me@example.com 了');
    await sendRuntimeText('t', claudeCodeRuntime, '看一下 @a.ts');
    expect(submitText.mock.calls.map(([, text]) => text)).toEqual(['看一下 @a.ts ', '寄到 me@example.com 了', '看一下 @a.ts']);
    await sendRuntimeText('t', codexCliRuntime, '@src/a.ts');
    expect(submitPasted).toHaveBeenCalledWith('t', '@src/a.ts ', 100);
  });


  it("pastes for a runtime that wants pasted text, with its own measured submit delay", async () => {
    await sendRuntimeText('t', codexCliRuntime, 'hi\nthere');
    expect(submitPasted).toHaveBeenCalledWith('t', 'hi\nthere', 100);
    expect(submitText).not.toHaveBeenCalled();
  });

  it('still types a slash command, so the CLI reads it as a command', async () => {
    await sendRuntimeText('t', codexCliRuntime, '/model');
    expect(submitText).toHaveBeenCalledWith('t', '/model', 100);
    expect(submitPasted).not.toHaveBeenCalled();
  });

  it('pastes text that spans lines or is long for any CLI, so a typed piece never splits a path', async () => {
    const paths = Array.from({ length: 8 }, (_, i) => `/uploads/b5f45274/${i}68d357c-c6a0-4c4e-988a-00c8e1a0b151.jpg`).join('\n');
    await sendRuntimeText('t', claudeCodeRuntime, `看這些\n${paths}`);
    await sendRuntimeText('t', claudeCodeRuntime, 'x'.repeat(600));
    expect(submitPasted.mock.calls.map(([, text]) => (text as string).length)).toEqual([4 + paths.length, 600]);
    await sendRuntimeText('t', claudeCodeRuntime, '/model\nsonnet');
    expect(submitText).toHaveBeenCalledOnce();
  });

  it('leaves tmux its shared default when the runtime has not measured one', async () => {
    await sendRuntimeText('t', claudeCodeRuntime, 'hi');
    await sendRuntimeText('t', undefined, 'hi');
    expect(submitText.mock.calls).toEqual([['t', 'hi'], ['t', 'hi']]);
    expect(submitPasted).not.toHaveBeenCalled();
  });
});

describe('stopKeyFor', () => {
  it("uses the runtime's verified interrupt key", () => {
    expect(claudeCodeRuntime.interruptReply).toBe('Escape');
    expect(stopKeyFor(claudeCodeRuntime)).toBe('Escape');
    expect(stopKeyFor(codexCliRuntime)).toBe('Escape');
  });

  it("uses Agy's verified Escape, and keeps the historical Escape for an unknown runtime", () => {
    expect(agyRuntime.interruptReply).toBe('Escape');
    expect(stopKeyFor(agyRuntime)).toBe('Escape');
    expect(stopKeyFor(undefined)).toBe('Escape');
  });
});
