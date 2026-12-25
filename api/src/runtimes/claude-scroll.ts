import { claudeInputBoxShown, claudeInputBoxTop } from '../providers/claude-input-box.js';
import { claudePaneShowsBusy } from '../providers/claude.js';
import type { PaneScrollSupport } from './types.js';

// Claude Code's own scrolling of its full-screen view, which the terminal
// view pages through to collect its history (ADR 0055 決策 3).
// Verified against Claude Code 2.1.312 in an isolated tmux 3.8, 2026-10-28,
// 133×40 and 56×40 panes (captures in test/fixtures/pane-scroll/claude-code/):
// - PageUp moves the conversation 17 rows in a 40-row pane (36 rows above
//   the input box: half of the 35 it scrolls, rounded down), fewer for the
//   last step at the very top; then PageUp changes nothing. The input box,
//   its footer and the status line stay pinned at the bottom. The redraw
//   lands within ~35 ms.
// - Ctrl+End jumps straight back to the bottom and leaves a draft in the
//   input box, and its cursor, as they were; at the bottom it does nothing.
// - Scrolled back, the last conversation row carries a hint drawn over its
//   right part: "Jump to bottom: fn+↓ to scroll", or "1 new message: fn+↓
//   to scroll" once something new arrived below. Over CJK text the hint can
//   land mid-row with the row's leftovers after it ("… to scroll ython").
//   Under it is one blank row, then the input box.
// - Scrolled back while a prompt of the user's is above the screen, the top
//   row is that prompt, pinned ("❯ 不要用工具…", one row, cut with "…"), not
//   the conversation's own row there.
// - A question (AskUserQuestion) or a menu (/model) takes the input box's
//   place, and PageUp then moves the menu's selection instead (/model:
//   straight to option 1). A question that arrives while scrolled back is
//   not on screen at all: only the conversation and the hint are.
// - Sending a message jumps back to the bottom by itself. Esc still
//   interrupts a reply while scrolled back (the view stays where it is).

// "fn+↓" is what macOS shows; the key's name is not relied on.
const SCROLLED_HINT = /(?:Jump to bottom|\d+ new messages?): \S+ to scroll/;

/**
 * The hint sits on the last line of the conversation: right above the
 * input box's top rule, or the screen's last line when a question that
 * arrived while scrolled back has taken the box away. Claude's own notices
 * can stand between it and the box (2.1.312: the "How is Claude doing this
 * session?" survey, two lines), so the last few lines are read; nothing
 * further up, so a reply quoting the hint doesn't count.
 */
const HINT_LOOKBACK_LINES = 4;

function hintRow(lines: readonly string[]): number {
  const top = claudeInputBoxTop(lines);
  let seen = 0;
  for (let i = (top === -1 ? lines.length : top) - 1; i >= 0 && seen < HINT_LOOKBACK_LINES; i--) {
    if (lines[i]!.trim() === '') continue;
    seen++;
    if (SCROLLED_HINT.test(lines[i]!)) return i;
  }
  return -1;
}

function scrolledBack(paneText: string): boolean {
  return hintRow(paneText.split('\n')) !== -1;
}

export const claudePaneScroll: PaneScrollSupport = {
  keys: { up: 'PPage', bottom: 'C-End' },
  showsInputBox: claudeInputBoxShown,
  showsBusy: claudePaneShowsBusy,
  scrolledBack,
  historyRows(lines, where) {
    const box = claudeInputBoxTop(lines);
    if (box === -1) return null;
    if (where === 'bottom') return hintRow(lines) === -1 ? { start: 0, end: box } : null;
    const hint = hintRow(lines);
    if (hint === -1) return null;
    // Not at the top, row 0 may be the pinned prompt: left to the page
    // above, which shows that row lower down.
    return { start: where === 'top' ? 0 : 1, end: hint };
  },
  stepRows: (rowsAboveBox) => Math.floor((rowsAboveBox - 1) / 2),
};
