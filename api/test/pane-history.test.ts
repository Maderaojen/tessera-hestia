import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudePaneScroll } from '../src/runtimes/claude-scroll.js';
import { followLive, paneLines, stitchPages, type HistoryPage, type PaneLine } from '../src/sync/paneHistory.js';

// Real pages of Claude Code 2.1.312 (isolated tmux 3.8, 2026-10-28, `-e`
// captures): page-00 at the bottom, then one per PageUp until PageUp
// changed nothing (the last page is the top). Two conversations: "1 到 200"
// alone (harvest-numbers-*), and the same followed by a reply with Bash
// output, a table, a list, a code block and a long paragraph
// (harvest-mixed-*), each in the user's 133×40 and a narrow 56×40 pane.
// resumed-*.txt: the same conversation resumed in a 500-row pane, where
// all of it fits on one screen: what the pages must add up to.
// live-mixed-*: the bottom screen every 250 ms while that reply came in.
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'pane-scroll', 'claude-code');

function capturesIn(dir: string, pattern: RegExp): PaneLine[][] {
  const folder = path.join(FIXTURES, dir);
  return readdirSync(folder)
    .filter((name) => pattern.test(name))
    .sort()
    .map((name) => paneLines(readFileSync(path.join(folder, name), 'utf8')));
}

const pagesOf = (dir: string) => capturesIn(dir, /^page-\d+\.txt$/);

function asPages(captures: PaneLine[][], topReached: boolean): HistoryPage[] {
  return captures.map((lines, i) => {
    const where = i === 0 ? 'bottom' : topReached && i === captures.length - 1 ? 'top' : 'scrolled';
    const rows = claudePaneScroll.historyRows(lines.map((line) => line.plain), where);
    if (!rows) throw new Error(`page ${i} is not a ${where} page`);
    return { lines, ...rows };
  });
}

function stitched(dir: string): string[] {
  const pages = asPages(pagesOf(dir), true);
  const { history, pagesUsed } = stitchPages(pages, claudePaneScroll.stepRows(pages[0]!.end));
  expect(pagesUsed).toBe(pages.length);
  return [...history, ...pages[0]!.lines.slice(pages[0]!.start, pages[0]!.end)].map((line) => line.plain);
}

function fromLogoToLastTurn(lines: string[]): string[] {
  const start = lines.findIndex((line) => line.includes('Claude Code v'));
  let end = lines.length - 1;
  while (end >= 0 && !lines[end]!.startsWith('✻ ')) end--;
  return lines.slice(start, end + 1);
}

// Resumed, Claude sums the reply's tool calls up as "ran 1 shell command"
// where the session that ran them showed "ran 2 shell commands": a
// difference in how it was drawn, not in the paging.
function resumed(dir: string, file: string): string[] {
  const lines = readFileSync(path.join(FIXTURES, dir, file), 'utf8').split('\n').map((line) => line.trimEnd());
  return fromLogoToLastTurn(lines).map((line) => line.replace('ran 1 shell command', 'ran 2 shell commands'));
}

describe('stitching Claude Code pages back together', () => {
  it.each(['harvest-numbers-133x40.2.1.312', 'harvest-numbers-56x40.2.1.312'])('%s: 1 to 200 exactly, nothing twice, nothing missing', (dir) => {
    const lines = stitched(dir);
    const numbers = lines.map((line) => /^(?:⏺ | {2})(\d+)$/.exec(line)?.[1]).filter((n) => n !== undefined).map(Number);
    expect(numbers).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    expect(lines.filter((line) => line.startsWith('❯ 不要用工具'))).toHaveLength(1);
    expect(lines.some((line) => /Jump to bottom/.test(line))).toBe(false);
  });

  it.each([
    ['harvest-mixed-133x40.2.1.312', 'resumed-133x500.txt'],
    ['harvest-mixed-56x40.2.1.312', 'resumed-56x500.txt'],
  ])('%s: the same rows as the whole conversation on one tall screen', (dir, truth) => {
    expect(fromLogoToLastTurn(stitched(dir))).toEqual(resumed(dir, truth));
  });

  it('ends every line that carries attributes with a reset', () => {
    const pages = asPages(pagesOf('harvest-mixed-56x40.2.1.312'), true);
    const { history } = stitchPages(pages, claudePaneScroll.stepRows(pages[0]!.end));
    const coloured = history.filter((line) => line.ansi.includes('\x1b'));
    expect(coloured.length).toBeGreaterThan(10);
    for (const line of coloured) expect(line.ansi.endsWith('\x1b[0m')).toBe(true);
  });

  it('carries an attribute left on across a newline into the next line', () => {
    // 2.1.312 draws the pinned prompt on a grey background and switches the
    // background off only at the start of the next line.
    const [pinned, next] = paneLines('\x1b[38;5;239m\x1b[48;5;237m❯ 請先用\x1b[39m\n\x1b[49m  │ 1    │');
    expect(pinned).toEqual({ ansi: '\x1b[38;5;239m\x1b[48;5;237m❯ 請先用\x1b[39m\x1b[0m', plain: '❯ 請先用' });
    expect(next).toEqual({ ansi: '\x1b[38;5;239m\x1b[48;5;237m\x1b[39m\x1b[49m  │ 1    │\x1b[0m', plain: '  │ 1    │' });
    expect(paneLines('\x1b[1mbold\x1b[0m\nplain')[1]).toEqual({ ansi: 'plain', plain: 'plain' });
  });

  it('stops at a page that does not line up, keeping what came before it', () => {
    const numbers = asPages(pagesOf('harvest-numbers-133x40.2.1.312'), true);
    const mixed = asPages(pagesOf('harvest-mixed-133x40.2.1.312'), true);
    const { history, pagesUsed } = stitchPages([...numbers.slice(0, 3), mixed[2]!], 17);
    expect(pagesUsed).toBe(3);
    expect(history.at(-1)!.plain).toBe('  167');
    expect(history[0]!.plain).toBe('  135');
  });

  it('when the paging stopped short of the top, leaves the last page’s first row out (it may be the pinned prompt)', () => {
    const pages = asPages(pagesOf('harvest-numbers-133x40.2.1.312').slice(0, 4), false);
    const { history } = stitchPages(pages, 17);
    expect(history.some((line) => line.plain.startsWith('❯'))).toBe(false);
    expect(history[0]!.plain).toBe('  118');
  });

  it('finds the step without the hint, and at the top a shorter one', () => {
    const pages = asPages(pagesOf('harvest-numbers-56x40.2.1.312'), true);
    expect(stitchPages(pages, null).history).toEqual(stitchPages(pages, 17).history);
  });
});

describe('following the live screen as new output pushes lines off its top', () => {
  const rowsOf = (lines: PaneLine[]) => {
    const rows = claudePaneScroll.historyRows(lines.map((line) => line.plain), 'bottom')!;
    return lines.slice(rows.start, rows.end);
  };

  it.each(['live-mixed-133x40.2.1.312', 'live-mixed-56x40.2.1.312'])('%s: what scrolled off, then the screen, is the conversation as resumed', (dir) => {
    const frames = capturesIn(dir, /^live-\d+\.txt$/).map(rowsOf);
    let before = frames[0]!;
    let history: PaneLine[] = [];
    for (const live of frames.slice(1)) {
      const next = followLive(history, before, live);
      expect(next).not.toBeNull();
      history = next!;
      before = live;
    }
    expect(history.length).toBeGreaterThan(20);
    // Rows that scrolled off are settled; the last screen's lower part may
    // still have been coming in, so only its upper half is held to the truth.
    const settled = [...history, ...before.slice(0, Math.floor(before.length / 2))].map((line) => line.plain);
    const truth = resumed(dir.replace('live-', 'harvest-'), dir.includes('133') ? 'resumed-133x500.txt' : 'resumed-56x500.txt');
    const at = truth.indexOf(settled[0]!);
    expect(at).toBeGreaterThan(0);
    expect(settled).toEqual(truth.slice(at, at + settled.length));
  });

  it('takes rows back out of the history when a block above shrinks', () => {
    const line = (plain: string): PaneLine => ({ ansi: plain, plain });
    const history = ['a', 'b', 'c'].map(line);
    const before = ['d', 'e', 'f', 'g', 'running 1…', 'x'].map(line);
    const live = ['b', 'c', 'd', 'e', 'f', 'g', 'ran 2'].map(line);
    expect(followLive(history, before, live)!.map((l) => l.plain)).toEqual(['a']);
  });

  it('says so when the screen no longer leads on from the history', () => {
    const line = (plain: string): PaneLine => ({ ansi: plain, plain });
    expect(followLive([], ['a', 'b', 'c', 'd'].map(line), ['p', 'q', 'r', 's'].map(line))).toBeNull();
  });
});
