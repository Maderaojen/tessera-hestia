import { claudeInputBoxTop } from '../providers/claude-input-box.js';
import type { ReplyDraftReading } from './types.js';

// The reply Claude Code is writing, read off its screen before it reaches
// the transcript: Claude writes a text block to the transcript only once
// the block is done, so a long answer otherwise shows all at once. Verified against Claude Code 2.1.312 in an
// isolated tmux, 133×40 and 56×40 panes, 2026-10-28 (captures in
// test/fixtures/pane-scroll/claude-code/live-mixed-*):
// - While a text block is being written, it is the last thing above the
//   input box (with blank rows between when the conversation is shorter
//   than the screen): "⏺ " and its first line at the start of a row, every further
//   row indented two spaces, rendered (headings bold, tables drawn with box
//   characters), no spinner under it. A long one's first rows are pushed
//   off the screen's top.
// - While a tool runs or the model thinks, a spinner row ("✽ Doing… (4s ·
//   ↓ 156 tokens)"), often with a "⎿  Tip:" row, is right above the box;
//   a tool's block has "⎿" rows. The tool's "⏺" blinks: some captures have
//   none.
// - Once it is done, a "✻ Worked for 11s · done" row is above the box.
// - The row right above the box's top rule is Claude's notice row: blank,
//   or a notice indented like the reply ("  tmux focus-events off · add
//   …", a real pane at 100×40, 2026-10-29), so it is never read as reply.
// - The footer under the box can't tell: "esc to interrupt" shows there
//   with the default status line, not under a custom one (the same 2.1.312
//   at 100×40 with the user's status line), so it isn't relied on.
// - A message sent while the reply is written waits under it, after blank
//   rows: "❯ " and its first line, its further lines indented two spaces,
//   one blank row between two such messages, and "ctrl+x ctrl+s to send
//   now" under the last (a real pane, 2026-10-29); the input box then says
//   "Press up to edit queued messages", also in the moment before the hint
//   is drawn. It is skipped: the reply above goes on being written.
// Anything else (a question, a menu, the box gone) reads as no draft.

const BLOCK_HEAD = /^⏺ \S/;
const PROMPT_ROW = /^❯\s/;
const SEND_NOW_HINT = /^ {2}\S.* to send now$/;
// The input box puts a no-break space after its "❯".
const QUEUED_IN_BOX = /^❯\s+Press up to edit queued messages/;

// The last row above the messages waiting in the queue, when the bottom
// rows are such messages (their "send now" hint, or the input box saying
// some wait); `bottom` otherwise; -1 when the rows don't read as such a block.
function aboveQueued(lines: readonly string[], bottom: number, queuedInBox: boolean): number {
  let i: number;
  if (SEND_NOW_HINT.test(lines[bottom]!)) i = bottom - 1;
  else if (queuedInBox) i = bottom;
  else return bottom;
  for (;;) {
    // One message: its indented lines up to its "❯ " row.
    let top = i;
    while (top >= 0 && lines[top]!.startsWith('  ')) top--;
    if (top < 0 || !PROMPT_ROW.test(lines[top]!)) return -1;
    i = top - 1;
    while (i >= 0 && lines[i] === '') i--;
    if (i < 0) return -1;
    if (PROMPT_ROW.test(lines[i]!)) continue;
    // Indented rows right under a "❯ " row are another message's.
    let above = i;
    while (above >= 0 && lines[above]!.startsWith('  ')) above--;
    if (lines[i]!.startsWith('  ') && above >= 0 && PROMPT_ROW.test(lines[above]!)) continue;
    return i;
  }
}

export function claudeReplyDraft(paneText: string): ReplyDraftReading | null {
  const lines = paneText.split('\n').map((line) => line.trimEnd());
  const box = claudeInputBoxTop(lines);
  if (box === -1) return null;

  // Above the notice row.
  let bottom = box - 2;
  while (bottom >= 0 && lines[bottom] === '') bottom--;
  if (bottom >= 0) bottom = aboveQueued(lines, bottom, QUEUED_IN_BOX.test(lines[box + 1] ?? ''));
  // A spinner, a "done" row, a prompt: not text being written. A block of
  // one row so far is its "⏺ " row alone.
  if (bottom < 0 || !(lines[bottom]!.startsWith('  ') || BLOCK_HEAD.test(lines[bottom]!))) return null;

  const rows: string[] = [];
  let partial = true;
  for (let i = bottom; i >= 0; i--) {
    const line = lines[i]!;
    if (line.startsWith('  ⎿')) return null;
    if (line === '' || line.startsWith('  ')) {
      rows.push(line.slice(2));
      continue;
    }
    if (!BLOCK_HEAD.test(line)) return null;
    rows.push(line.slice(2));
    partial = false;
    break;
  }
  rows.reverse();
  while (rows.length && rows[0] === '') rows.shift();
  const text = rows.join('\n').trimEnd();
  return text ? { text, partial } : null;
}
