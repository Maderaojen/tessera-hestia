import { stripAnsi, undimmedText } from './pane-ansi.js';

// What Claude Code's input box holds, and how to empty it. Verified against
// Claude Code 2.1.314 in an isolated tmux, 120×40, 2026-10-30 (captures in
// test/fixtures/cancelled-send/):
// - Esc before any reply comes back (0.6 s and 4 s after the send, the
//   model still thinking) cancels the send and puts its text back into the
//   box, drawn like typed text (not dim). Only its user record stays in
//   the transcript: no reply, no interrupt marker, no turn_duration, and
//   the next message's parentUuid skips it. Esc once text is being written
//   writes the interrupt marker and leaves the box empty.
// - In the box, the first row starts "❯ " (a no-break space), every
//   further row (a new line, or a long line wrapping) is indented two
//   spaces. Past about 15 rows the box shows only its last rows, the
//   first of them still starting "❯ ". A long bracketed paste comes back as
//   "[Pasted text #N +M lines]", N a new number, M the lines after the first.
// - Dim text in the box is never typed: the first-start placeholder
//   (`Try "…"`), a suggestion, "Press up to edit queued messages".
// - C-u deletes the row the cursor is on (only the screen row when a line
//   wraps), BSpace joins it to the row above; on an empty box neither does
//   anything. Esc twice also empties it, but on an empty box it opens the
//   Rewind menu, so it is never used.

// The one place that says where the box is: a "❯" line with a full-width
// rule right above it and another closing it below (not necessarily the
// next line: a multi-line draft wraps inside the box). A submitted prompt
// echoed in the scrollback ("❯ /status") has no rule right above it.
// A session with a name (`-n`, which the app passes) carries it at the
// right end of the top rule: "────── my-session ─".
const RULE = /^─{20,}(?: .+ ─+)?\s*$/;
const RULE_START = /^─{20,}/;
const PROMPT = /^❯(?:\s|$)/;

/** The input box in a pane's plain lines: its "❯" row and its closing rule; null when there is no box. */
export function findClaudeInputBox(lines: readonly string[]): { at: number; closing: number } | null {
  for (let at = lines.length - 1; at > 0; at -= 1) {
    if (!PROMPT.test(lines[at]!) || !RULE.test(lines[at - 1]!)) continue;
    const closing = lines.findIndex((line, i) => i > at && RULE.test(line));
    if (closing !== -1) return { at, closing };
  }
  return null;
}

/** The line index of the input box's top rule, or -1 when there is no box. */
export function claudeInputBoxTop(lines: readonly string[]): number {
  const box = findClaudeInputBox(lines);
  return box ? box.at - 1 : -1;
}

/**
 * Whether Claude Code's input box is on screen, busy or not. A menu or a
 * question takes its place (2.1.312: the AskUserQuestion menu, /model), and
 * while the view is scrolled back the box stays pinned at the bottom
 * (runtimes/claude-scroll.ts).
 */
export function claudeInputBoxShown(paneText: string): boolean {
  return claudeInputBoxTop(paneText.split('\n')) !== -1;
}

/**
 * claudeInputBoxTop for a box that may be cut off: no closing rule needed,
 * and anything may follow the top rule's line. Looser on purpose, and only
 * for finding the spinner above the box: with the box's end off the capture,
 * the strict reading finds no box, so a working CLI would no longer read as
 * busy. Never use it to call the CLI idle.
 */
export function claudeInputBoxTopMaybeCut(lines: readonly string[]): number {
  for (let i = lines.length - 1; i > 0; i -= 1) {
    if (PROMPT.test(lines[i]!) && RULE_START.test(lines[i - 1]!)) return i - 1;
  }
  return -1;
}

/**
 * The text typed into Claude Code's input box, from a capture with
 * attributes (`capture-pane -e`): its rows joined with newlines, without
 * the marker or the indent; '' when it holds nothing typed (blank, or only
 * dim text); null when the box isn't on screen.
 */
export function readClaudeInputText(ansiPane: string): string | null {
  const raw = ansiPane.split('\n');
  const box = findClaudeInputBox(raw.map(stripAnsi));
  if (!box) return null;
  const { at, closing } = box;
  let dim = undimmedText(raw[at - 1]!).dimAtEnd;
  const rows: string[] = [];
  for (let i = at; i < closing; i += 1) {
    const read = undimmedText(raw[i]!, dim);
    dim = read.dimAtEnd;
    let text = read.text.replace(/\u00a0/g, ' ').replace(/\s+$/, '');
    text = i === at ? text.replace(/^❯ ?/, '') : text.replace(/^ {2}/, '');
    rows.push(text);
  }
  while (rows.length && rows.at(-1) === '') rows.pop();
  return rows.join('\n');
}

const collapse = (text: string) => text.replace(/\s+/g, '');
// A box showing only a short end of the text could as well hold something
// typed; a scrolled box shows about 15 rows, far more than this.
const MIN_SCROLLED_LENGTH = 20;
const PASTED = /^\[Pasted text #\d+ \+(\d+) lines\]$/;

/**
 * Whether the box (readClaudeInputText) holds `text` as the CLI puts a
 * cancelled send back: the whole of it, however it wraps; the end of a
 * long one the box scrolled to; or the placeholder of a long paste with
 * the same number of lines.
 */
export function cancelledTextInBox(box: string, text: string): boolean {
  const shown = collapse(box);
  const sent = collapse(text);
  if (!shown || !sent) return false;
  if (shown === sent) return true;
  const pasted = PASTED.exec(box.trim());
  if (pasted) return Number(pasted[1]) === text.split('\n').length - 1;
  return shown.length >= MIN_SCROLLED_LENGTH && sent.endsWith(shown);
}

// Rows a line can take in the narrowest pane looked at (56 columns, CJK
// characters two wide).
const NARROW_ROW_CHARS = 24;
const MAX_ROWS = 400;

/**
 * Keys that empty a box holding `text`: C-u and BSpace for every row it can
 * take, and one more C-u. More than it needs is harmless (both do nothing
 * on an empty box); the box is read again afterwards all the same.
 */
export function claudeClearInputKeys(text: string): ('C-u' | 'BSpace')[] {
  const rows = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / NARROW_ROW_CHARS)), 0);
  const keys: ('C-u' | 'BSpace')[] = [];
  for (let i = 0; i < Math.min(rows + 1, MAX_ROWS); i += 1) keys.push('C-u', 'BSpace');
  keys.push('C-u');
  return keys;
}
