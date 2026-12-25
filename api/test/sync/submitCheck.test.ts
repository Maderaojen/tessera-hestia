import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the box reads, one value per reading; tmux itself is never reached.
let boxReadings: (string | null)[] = [];
const sendKey = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../../src/multiplexer/index.js', () => ({ sendKey: (...args: unknown[]) => sendKey(...args) }));
vi.mock('../../src/sync/inputBox.js', () => ({
  readsInputBox: (runtime: { inputBox?: unknown } | undefined) => !!runtime?.inputBox,
  readInputBox: vi.fn(async () => (boxReadings.length > 1 ? boxReadings.shift()! : boxReadings[0] ?? null)),
  sleep: async () => {},
}));

const { confirmSubmitted } = await import('../../src/sync/submitCheck.js');
const { claudeCodeRuntime } = await import('../../src/runtimes/claude-code.js');
const { agyRuntime } = await import('../../src/runtimes/agy.js');

// One of the sends that stayed in Claude Code's box on 2026-11-02 (17:26).
const SENT = '有一格空了，是什麼？\n背景現在沒問題了\n\n/Users/jen-mbpr/.config/madera/hestia-dev/uploads/b5f45274-9e6f-48ab-bb3e-6d7328f09eca/63458da5-6837-47a4-8284-8f45eb722d3f.png';

beforeEach(() => { sendKey.mockClear(); boxReadings = []; });

describe('confirmSubmitted', () => {
  // One reading every 250 ms; an Enter at most every 750 ms.
  it('presses Enter again when the CLI lost the one after the paste, and stops once the box is empty', async () => {
    boxReadings = [SENT, SENT, SENT, SENT, ''];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'submitted', enters: 1 });
    expect(sendKey.mock.calls).toEqual([['t', 'Enter']]);
  });

  it('keeps watching while the box is still empty after the paste: the CLI draws it only after a moment', async () => {
    // 2026-11-03: the first reading was empty, the paste showed up after it,
    // and a check that stopped there left the send in the box.
    boxReadings = ['', '', SENT, SENT, ''];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'submitted', enters: 1 });
  });

  it('counts the text with the lost Enter taken as a new line as still in the box', async () => {
    boxReadings = [`${SENT}\n`, `${SENT}\n`, `${SENT}\n`, ''];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'submitted', enters: 1 });
  });

  it('presses nothing when the first Enter was taken', async () => {
    boxReadings = [''];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'submitted', enters: 0 });
    expect(sendKey).not.toHaveBeenCalled();
  });

  it('presses nothing when the text is gone before an Enter is due', async () => {
    boxReadings = [SENT, ''];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'submitted', enters: 0 });
    expect(sendKey).not.toHaveBeenCalled();
  });

  it('presses nothing for something else in the box (typed there meanwhile)', async () => {
    boxReadings = ['我在終端機打的字'];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'submitted', enters: 0 });
    expect(sendKey).not.toHaveBeenCalled();
  });

  it('gives up after a few Enters, saying the text is still held', async () => {
    boxReadings = [SENT];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'held', enters: 2 });
    expect(sendKey).toHaveBeenCalledTimes(2);
  });

  it("reads Claude Code's real box: the pasted upload held after a lost Enter, and empty after the next one", () => {
    // Captured in an isolated tmux, Claude Code 2.1.316 (fixtures/paste-submit).
    const fixture = (name: string) => readFileSync(path.join(import.meta.dirname, '../fixtures/paste-submit', name), 'utf-8');
    const sent = fixture('pasted-upload.txt');
    const held = claudeCodeRuntime.inputBox!.read(fixture('claude.pasted-upload-held.2.1.316.ansi.txt'));
    expect(held).not.toBeNull();
    expect(claudeCodeRuntime.inputBox!.holdsCancelled(held!, sent)).toBe(true);
    expect(claudeCodeRuntime.inputBox!.read(fixture('claude.pasted-upload-sent.2.1.316.ansi.txt'))).toBe('');
  });

  it('leaves a box it cannot read, and a runtime with no reading, alone', async () => {
    boxReadings = [null];
    expect(await confirmSubmitted('t', claudeCodeRuntime, SENT)).toEqual({ kind: 'unread', enters: 0 });
    expect(await confirmSubmitted('t', agyRuntime, SENT)).toEqual({ kind: 'unread', enters: 0 });
    expect(sendKey).not.toHaveBeenCalled();
  });
});
