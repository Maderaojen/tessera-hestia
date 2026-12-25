import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readScreen = vi.fn();
const screenSize = vi.fn();
const sendKey = vi.fn();
vi.mock('../src/multiplexer/index.js', () => ({
  readScreen: (...args: unknown[]) => readScreen(...args),
  screenSize: (...args: unknown[]) => screenSize(...args),
  sendKey: (...args: unknown[]) => sendKey(...args),
}));
const holdPane = vi.fn();
vi.mock('../src/streams/pane-stream.js', () => ({ holdPane: (...args: unknown[]) => holdPane(...args) }));

const { stripAnsi } = await import('../src/providers/pane-ansi.js');
const { claudePaneScroll } = await import('../src/runtimes/claude-scroll.js');
const { paneLines } = await import('../src/sync/paneHistory.js');
const paneScroll = await import('../src/sync/paneScroll.js');

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'pane-scroll', 'claude-code');
const screen = (name: string) => readFileSync(path.join(FIXTURES, `${name}.2.1.312.txt`), 'utf8');
const plainOf = (ansi: string) => paneLines(ansi).map((line) => line.plain).join('\n');
const claude = { paneScroll: claudePaneScroll };
const codex = {};

// The pane as Claude Code 2.1.312 really showed "1 到 200" (133×40):
// PageUp turns to the next page it showed, until the top; Ctrl+End back to
// the bottom.
const PAGES_DIR = path.join(FIXTURES, 'harvest-numbers-133x40.2.1.312');
const PAGES = readdirSync(PAGES_DIR).filter((name) => /^page-\d+\.txt$/.test(name)).sort().map((name) => readFileSync(path.join(PAGES_DIR, name), 'utf8'));
let page: number;
let shown: string | null; // a fixed screen instead of the pages
let released: number;

function current(): string {
  return shown ?? PAGES[page]!;
}

beforeEach(() => {
  page = 0;
  shown = null;
  released = 0;
  readScreen.mockReset().mockImplementation(async (_target: string, opts?: { ansi?: boolean }) => (opts?.ansi || shown !== null ? current() : plainOf(current())));
  screenSize.mockReset().mockResolvedValue({ cols: 133, rows: 40, alternate: true });
  sendKey.mockReset().mockImplementation(async (_target: string, key: string) => {
    if (key === 'PPage') page = Math.min(page + 1, PAGES.length - 1);
    if (key === 'C-End') page = 0;
  });
  holdPane.mockReset().mockImplementation(() => () => { released++; });
  paneScroll.__resetForTests();
});

afterEach(() => {
  paneScroll.__resetForTests();
  vi.useRealTimers();
});

const historyOf = (content: string) => content.split('\n').map((line) => stripAnsi(line).trimEnd());

describe('collecting a full-screen CLI’s history', () => {
  it('pages back to the top, comes back down, and the view shows 1 to 200 once each', async () => {
    const result = await paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    expect(result).toMatchObject({ status: 'collected', complete: true, pages: PAGES.length - 1 });
    expect(page).toBe(0);
    expect(sendKey).toHaveBeenLastCalledWith('hestia-x', 'C-End');
    expect(released).toBe(1);

    const view = paneScroll.composeView('hestia-x', claude, PAGES[0]!, { ansi: true, lines: 2000 });
    const lines = historyOf(view.content);
    const numbers = lines.map((line) => /^(?:⏺ | {2})(\d+)$/.exec(line)?.[1]).filter((n) => n !== undefined).map(Number);
    expect(numbers).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    expect(view).toMatchObject({ complete: true, ready: true, lost: false });
    expect(view.historyLines).toBe(lines.length - PAGES[0]!.split('\n').length);
  });

  it('stops once it has the lines asked for, and the view shows only as many as its stream asks', async () => {
    const result = await paneScroll.harvestHistory('hestia-x', claude, { lines: 30 });
    expect(result).toMatchObject({ status: 'collected', complete: false, pages: 2 });
    expect(page).toBe(0);
    const view = paneScroll.composeView('hestia-x', claude, PAGES[0]!, { ansi: true, lines: 10 });
    expect(view.historyLines).toBe(10);
    expect(historyOf(view.content).slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `  ${158 + i}`));
  });

  it('leaves the CLI alone while it works, shows a question, or someone scrolled it from their own terminal', async () => {
    await expect(paneScroll.harvestHistory('hestia-x', claude, { lines: 300, busy: true })).resolves.toEqual({ status: 'unavailable', reason: 'busy' });
    for (const name of ['bottom.question', 'menu.model']) {
      shown = screen(name);
      await expect(paneScroll.harvestHistory('hestia-x', claude, { lines: 300 })).resolves.toEqual({ status: 'unavailable', reason: 'busy' });
    }
    shown = screen('scrolled.idle');
    await expect(paneScroll.harvestHistory('hestia-x', claude, { lines: 300 })).resolves.toEqual({ status: 'unavailable', reason: 'scrolled_back' });
    shown = null;
    await expect(paneScroll.harvestHistory('hestia-x', codex, { lines: 300 })).resolves.toEqual({ status: 'unavailable', reason: 'unsupported' });
    screenSize.mockResolvedValue({ cols: 133, rows: 40, alternate: false });
    await expect(paneScroll.harvestHistory('hestia-x', claude, { lines: 300 })).resolves.toEqual({ status: 'unavailable', reason: 'unsupported' });
    expect(sendKey).not.toHaveBeenCalled();
    expect(holdPane).not.toHaveBeenCalled();
  });

  it('one at a time: a second ask gets the running one’s result', async () => {
    const first = paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    const second = paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    expect(second).toBe(first);
    await first;
    expect(holdPane).toHaveBeenCalledTimes(1);
  });

  it('a judgment reading the screen meanwhile stops it after its page and reads the bottom', async () => {
    const harvesting = paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    await vi.waitFor(() => expect(page).toBeGreaterThan(1));
    const read = await paneScroll.captureAtBottom('hestia-x', claude);
    expect(read).toBe(plainOf(PAGES[0]!));
    const result = await harvesting;
    expect(result).toMatchObject({ status: 'collected', complete: false });
    expect(result.status === 'collected' && result.pages).toBeLessThan(PAGES.length - 1);
    expect(page).toBe(0);
  });

  it('comes back down even when a key fails', async () => {
    sendKey.mockImplementation(async (_target: string, key: string) => {
      if (key === 'PPage') {
        page = 1;
        throw new Error('tmux went away');
      }
      if (key === 'C-End') page = 0;
    });
    await expect(paneScroll.harvestHistory('hestia-x', claude, { lines: 300 })).rejects.toThrow('tmux went away');
    expect(sendKey).toHaveBeenLastCalledWith('hestia-x', 'C-End');
    expect(page).toBe(0);
    expect(released).toBe(1);
  });
});

describe('the view following the live screen', () => {
  it('shows the screen alone until something was collected, and says a collection can start', () => {
    const view = paneScroll.composeView('hestia-x', claude, PAGES[0]!, { ansi: true, lines: 300 });
    expect(view).toEqual({ content: PAGES[0], historyLines: 0, complete: false, ready: true, lost: false });
    expect(paneScroll.composeView('hestia-x', claude, screen('bottom.question'), { ansi: false }).ready).toBe(false);
  });

  it('drops the history, and says so, when the screen stops leading on from it', async () => {
    await paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    const view = paneScroll.composeView('hestia-x', claude, screen('bottom.idle'), { ansi: true, lines: 2000 });
    expect(view).toMatchObject({ historyLines: 0, complete: false, lost: true });
    expect(view.content).toBe(screen('bottom.idle'));
  });

  it('shows a screen scrolled from someone’s own terminal without the history', async () => {
    await paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    const view = paneScroll.composeView('hestia-x', claude, screen('scrolled.idle'), { ansi: true, lines: 2000 });
    expect(view).toMatchObject({ historyLines: 0, ready: false, lost: false });
    // …and the history is still there once it is back at the bottom.
    expect(paneScroll.composeView('hestia-x', claude, PAGES[0]!, { ansi: true, lines: 2000 }).historyLines).toBeGreaterThan(150);
  });

  it('forgets the history when the last view closes', async () => {
    await paneScroll.harvestHistory('hestia-x', claude, { lines: 2000 });
    paneScroll.viewClosed('hestia-x');
    expect(paneScroll.composeView('hestia-x', claude, PAGES[0]!, { ansi: true }).historyLines).toBe(0);
  });
});

describe('reading the screen while it may be scrolled back from someone’s own terminal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sendKey.mockImplementation(async (_target: string, key: string) => {
      if (key === 'C-End') shown = screen('bottom.idle');
    });
  });

  it('captureAtBottom brings a scrolled view down first, and leaves one at the bottom alone', async () => {
    shown = screen('bottom.idle');
    const reading = paneScroll.captureAtBottom('hestia-x', claude);
    await vi.runAllTimersAsync();
    await expect(reading).resolves.toBe(screen('bottom.idle'));
    expect(sendKey).not.toHaveBeenCalled();

    shown = screen('scrolled.idle');
    const scrolled = paneScroll.captureAtBottom('hestia-x', claude);
    await vi.runAllTimersAsync();
    await expect(scrolled).resolves.toBe(screen('bottom.idle'));
    expect(sendKey).toHaveBeenCalledWith('hestia-x', 'C-End');
  });

  it('the reply poll leaves a reader at the input box where they are, and says busy/idle can’t be told', async () => {
    shown = screen('scrolled.busy');
    await expect(paneScroll.captureForReplyPoll('hestia-x', claude)).resolves.toEqual({ screen: screen('scrolled.busy'), scrolledBack: true });
    expect(sendKey).not.toHaveBeenCalled();
  });

  it('the reply poll brings the view down when a question took the input box out of sight', async () => {
    shown = screen('scrolled.question-hidden');
    sendKey.mockImplementation(async () => { shown = screen('bottom.question'); });
    const reading = paneScroll.captureForReplyPoll('hestia-x', claude);
    await vi.runAllTimersAsync();
    await expect(reading).resolves.toEqual({ screen: screen('bottom.question'), scrolledBack: false });
    expect(sendKey).toHaveBeenCalledWith('hestia-x', 'C-End');
  });

  it('never sends the jump key to a screen that does not show itself scrolled (a CLI that has gone)', async () => {
    shown = '$ ';
    const reading = paneScroll.returnToBottom('hestia-x', claude);
    await vi.runAllTimersAsync();
    await expect(reading).resolves.toBe(false);
    expect(sendKey).not.toHaveBeenCalled();
  });
});
