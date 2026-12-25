import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripAnsi } from '../src/providers/pane-ansi.js';
import { claudePaneScroll } from '../src/runtimes/claude-scroll.js';
import { getRuntimeDriver } from '../src/runtimes/index.js';

// Real captures of Claude Code 2.1.312 in an isolated tmux (2026-10-28);
// how each came about is in runtimes/claude-scroll.ts.
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'pane-scroll', 'claude-code');
const screen = (name: string) => readFileSync(path.join(FIXTURES, `${name}.2.1.312.txt`), 'utf8');

describe("Claude Code's own scrolling", () => {
  it('is what the claude-code runtime declares', () => {
    expect(getRuntimeDriver('claude-code')?.paneScroll).toBe(claudePaneScroll);
    expect(claudePaneScroll.keys).toEqual({ up: 'PPage', bottom: 'C-End' });
  });

  it('reads the hint drawn over a CJK row with the row’s leftovers after it (56 columns)', () => {
    const page = stripAnsi(readFileSync(path.join(FIXTURES, 'harvest-mixed-56x40.2.1.312', 'page-06.txt'), 'utf8'));
    expect(page).toMatch(/to scroll ython/);
    expect(claudePaneScroll.scrolledBack(page)).toBe(true);
  });

  it('says which rows of a page are conversation', () => {
    const rows = (name: string, where: 'bottom' | 'scrolled' | 'top') => claudePaneScroll.historyRows(screen(name).split('\n'), where);
    // Everything above the input box's top rule.
    expect(rows('bottom.idle', 'bottom')).toEqual({ start: 0, end: 36 });
    // Without the pinned prompt on top, and from the hint row down.
    expect(rows('scrolled.idle', 'scrolled')).toEqual({ start: 1, end: 34 });
    expect(rows('scrolled.idle', 'top')).toEqual({ start: 0, end: 34 });
    // Not the page asked for: scrolled when it should be at the bottom, or no input box.
    expect(rows('scrolled.idle', 'bottom')).toBeNull();
    expect(rows('bottom.idle', 'scrolled')).toBeNull();
    expect(rows('menu.model', 'bottom')).toBeNull();
    expect(claudePaneScroll.stepRows(36)).toBe(17);
  });

  it.each([
    ['bottom.idle', false, true],
    ['scrolled.idle', true, true],
    ['scrolled.busy', true, true],
    // A question arrived while scrolled back: neither it nor the box is on screen.
    ['scrolled.question-hidden', true, false],
    // Claude's survey between the hint and the box.
    ['scrolled.survey-above-box', true, true],
    ['bottom.question', false, false],
    ['menu.model', false, false],
  ])('%s: scrolled back %s, input box %s', (name, scrolled, box) => {
    expect(claudePaneScroll.scrolledBack(screen(name))).toBe(scrolled);
    expect(claudePaneScroll.showsInputBox(screen(name))).toBe(box);
  });

  it('does not take a reply quoting the hint further up for one', () => {
    const lines = screen('bottom.idle').split('\n');
    lines.splice(3, 0, '  Jump to bottom: fn+↓ to scroll');
    expect(claudePaneScroll.scrolledBack(lines.join('\n'))).toBe(false);
  });
});
