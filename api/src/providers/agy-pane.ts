import type { InteractionOption } from '../contract/sessions.js';
import type { PaneInteraction } from './types.js';

// What Agy's own TUI shows, read from a plain capture (Agy 1.5.3, isolated
// tmux, 2026-11-13; test/fixtures/launch-screens/agy/ and
// test/fixtures/interaction-prompts/agy.*). Its input box stays drawn the
// whole time it works:
//
//   ⣯  Generating...                        ← only while it works
//   ──────────────────────────────────────
//   >
//   ──────────────────────────────────────
//   esc to cancel            Gemini 3.8 Flash · low
//
// and its footer's left text says which: "esc to cancel" while it works
// (a spinner line above the box: Generating / Working / Running command),
// "? for shortcuts" at rest, the mode ("accept-edits · …") or only the
// model when text is in the box, "press ctrl+c again to exit" after one
// Ctrl-C, "Press up to edit queued messages" while a message sent mid-reply
// waits (1.5.20). A slash command's completion list is drawn under the box (its
// own "esc to cancel" below it). A tool approval replaces the box.

const RULE = /^─{20,}\s*$/;
// 1.5.20: while a message sent mid-reply waits in Agy's own queue (drawn
// above the box, "▸ … (alt+m to send immediately)"), the footer reads
// "Press up to edit queued messages" instead; the queue only waits on work.
const BUSY_FOOTER = /^(?:esc to cancel|Press up to edit queued messages)\b/;
const HINTS = /^\s*↑\/↓ Navigate\b/;

function trimmed(paneText: string): string[] {
  const lines = paneText.split('\n').map((line) => line.replace(/\s+$/, ''));
  while (lines.length && lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * Agy's input box near the end of the pane: the index of its "> " line
 * between two full-width rules, and what is drawn below it. The trust menu
 * draws its cursor "> " with no rules around it; the login menu ("> 1.
 * Google OAuth") neither.
 */
function inputBox(paneText: string): { below: string[] } | null {
  const lines = trimmed(paneText);
  for (let i = lines.length - 2; i >= Math.max(1, lines.length - 12); i--) {
    if (!/^>(?: |$)/.test(lines[i]!) || /^>\s*\d+\.\s/.test(lines[i]!)) continue;
    if (!RULE.test(lines[i - 1]!) || !RULE.test(lines[i + 1] ?? '')) continue;
    return { below: lines.slice(i + 2).filter((line) => line.trim() !== '') };
  }
  return null;
}

/** Agy at work: its box with only the footer below it, the footer saying "esc to cancel". */
export function agyPaneBusy(paneText: string): boolean {
  const box = footerOnly(paneText);
  return !!box && BUSY_FOOTER.test(box[0]?.trim() ?? '');
}

/**
 * Agy at rest at its input box, ready for a message: the box with only its
 * footer below (no completion list), and the footer not saying it works.
 */
export function agyPaneIdle(paneText: string): boolean {
  const box = footerOnly(paneText);
  return !!box && !BUSY_FOOTER.test(box[0]?.trim() ?? '');
}

// A background task's row (1.5.20, a command run in the background):
// "  ● [08:57:22] npm --prefix web run dev running", drawn under the box
// over a rule of its own, the footer below that ("· 1 task(s) · /tasks").
const TASK_ROW = /^\s*\S\s+\[\d{2}:\d{2}:\d{2}\]\s/;

// The box's footer, when nothing else is drawn under the box but the
// background tasks' panel: at most two lines (a narrow pane wraps it), no
// completion row ("> /exit  Exit the CLI") and no key hints. null otherwise.
function footerOnly(paneText: string): string[] | null {
  const box = inputBox(paneText);
  if (!box) return null;
  let below = box.below;
  const tasks = below.findIndex((line) => !TASK_ROW.test(line));
  if (tasks > 0 && RULE.test(below[tasks]!)) below = below.slice(tasks + 1);
  if (below.length > 2) return null;
  return below.some((line) => /^\s*>\s/.test(line) || HINTS.test(line)) ? null : below;
}

// The tool approval Agy asks for (1.5.3), at the end of the pane:
//
//   Command                                  ← the tool's own heading
//   ──────────────────────────────────────
//   Requesting permission for:
//      touch made-by-agy.txt
//   Run this command?
//   > 1. Yes, run command
//     2. Yes, and always allow in this conversation for commands that start with 'touch'
//     3. Yes, and always allow for commands that start with 'touch' (Persist to settings.json)
//     4. No, cancel
//     ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
//   esc to cancel                 Gemini 3.8 Flash · low
//
// A file write shows "Create file", the path and a diff, then "Allow
// creation of this file?" over "1. Yes, allow creation" / "2. No, deny
// creation" and "↑/↓ Navigate · f full diff". "> " marks the cursor, Up and
// Down move it (wrapping), Enter takes the row: 1 ran the command, 4 ended
// the turn ("User declined the tool call"); Esc ends the turn too. Agy
// writes the tool step only once it is answered.

const QUESTION = /^(\S.*\?)$/;
const OPTION = /^(>\s*|\s*)(\d+)\.\s+(.*)$/;
const TOOL_HEADINGS: Record<string, string> = { Command: 'run_command', 'Create file': 'write_file', 'Edit file': 'write_file' };

/** The approval the pane ends with, or null when none is on screen. */
export function readAgyInteraction(paneText: string): PaneInteraction | null {
  const lines = trimmed(paneText);
  let end = lines.length - 1;
  if (end >= 0 && BUSY_FOOTER.test(lines[end]!.trim())) end -= 1;
  if (end < 0 || !HINTS.test(lines[end]!)) return null;

  const options: InteractionOption[] = [];
  let cursor: number | null = null;
  let questionAt = -1;
  // Lines under a row that aren't rows: the row's own text, wrapped.
  let wrapped: string[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const line = lines[i]!;
    const numbered = OPTION.exec(line);
    if (numbered) {
      if (numbered[1]!.trim() === '>') cursor = Number(numbered[2]);
      const label = [numbered[3]!.trim(), ...wrapped].join(' ');
      options.unshift({ number: Number(numbered[2]), label, description: null, freeText: false, amendable: false, checked: null });
      wrapped = [];
      continue;
    }
    // A blank line sets the key hints apart from the rows.
    if (!options.length && !wrapped.length && line.trim() === '') continue;
    // The question sits right above row 1 (a wrapped row's text may end in "?" too).
    if (options[0]?.number === 1 && !wrapped.length && QUESTION.test(line)) { questionAt = i; break; }
    // A row's text, wrapped: indented under the last row, but from the
    // pane's left edge between rows when Agy wraps a long one (1.5.20, a
    // long curl: its quoted command and "(Persist to settings.json)"
    // start at column 0). Anything else ends it: no approval.
    if (line.trim() === '' || RULE.test(line) || (!options.length && !/^\s{2,}\S/.test(line))) return null;
    wrapped.unshift(line.trim());
  }
  if (questionAt < 0 || cursor === null) return null;
  // Options numbered 1…n in order, as Agy draws them.
  if (options.some((option, index) => option.number !== index + 1)) return null;

  let ruleAt = -1;
  for (let i = questionAt - 1; i >= 0; i--) if (RULE.test(lines[i]!)) { ruleAt = i; break; }
  const about = lines.slice(ruleAt + 1, questionAt).map((line) => line.trim()).filter((line) => line !== '');
  const heading = ruleAt > 0 ? lines[ruleAt - 1]!.trim() : '';
  return {
    screen: {
      kind: 'permission',
      title: QUESTION.exec(lines[questionAt]!)![1]!,
      detail: about.length ? about.join('\n') : null,
      options,
      multiSelect: false,
      steps: null,
    },
    toolName: TOOL_HEADINGS[heading] ?? 'agy',
    cursor: options.findIndex((option) => option.number === cursor),
  };
}
