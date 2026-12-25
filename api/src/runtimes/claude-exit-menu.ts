import type { ExitConfirmChoice, ExitConfirmReading } from './types.js';

/**
 * Claude Code's question on /exit while background work runs (2.1.309,
 * the user's real pane, and 2.1.310, an isolated tmux, 2026-10-24;
 * test/fixtures/exit-menus/):
 *
 *   Background work is running
 *   The following will stop when you exit:
 *
 *   shell · <command>
 *
 *   ❯ 1. Exit and stop tasks
 *     2. Move to background and exit      (only when the CLI offers it)
 *     3. Stay
 *
 *   Enter to confirm · Esc to cancel
 *
 * A digit chooses its option at once; Esc stays (verified 2.1.310). "Move
 * to background and exit" hands the conversation to Claude's background
 * agents (the CLI's `background` choice), so it keeps running there — never
 * chosen by Hestia. Anything else between the question and the hints makes
 * the reading `unrecognised`.
 */

const QUESTION = /^\s*Background work is running\s*$/;
const HINTS = /^\s*Enter to confirm · Esc to cancel\s*$/;
const LABELS: Record<string, ExitConfirmChoice> = {
  'Exit and stop tasks': 'stop',
  'Move to background and exit': 'background',
  Stay: 'stay',
};
const CURSOR = ['❯', '>'];

export function readClaudeExitConfirm(paneText: string): ExitConfirmReading | null {
  const lines = paneText.split('\n');
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) if (QUESTION.test(lines[i]!)) { start = i; break; }
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && HINTS.test(line));
  // The menu must be what the screen ends with.
  if (end < 0 || lines.slice(end + 1).some((line) => line.trim() !== '')) return null;
  const items: string[] = [];
  const options: { choice: ExitConfirmChoice; number: number }[] = [];
  let selected: ExitConfirmChoice | null = null;
  let cursors = 0;
  for (const raw of lines.slice(start + 1, end)) {
    let line = raw.trim();
    if (!line || /^The following will stop when you exit:$/.test(line)) continue;
    const mark = CURSOR.find((candidate) => line.startsWith(candidate));
    if (mark) line = line.slice(mark.length).trim();
    const option = /^(\d)\.\s+(.+)$/.exec(line);
    if (option) {
      const choice = LABELS[option[2]!.trim()];
      if (!choice) return { kind: 'unrecognised' };
      options.push({ choice, number: Number(option[1]) });
      if (mark) { selected = choice; cursors += 1; }
      continue;
    }
    if (mark) return { kind: 'unrecognised' };
    // The work that would stop: "shell · <command>", "agent · <name>", …
    if (/^\S+ · .+/.test(line)) { items.push(line); continue; }
    return { kind: 'unrecognised' };
  }
  if (!options.some((option) => option.choice === 'stop') || !options.some((option) => option.choice === 'stay')) return { kind: 'unrecognised' };
  return { kind: 'recognised', options, selected: cursors === 1 ? selected : null, items };
}

/**
 * Whether Claude's screen shows background work still running: "… · N shell(s)
 * still running" under the last turn, or "· N shell(s)" in the footer.
 */
export function claudeScreenShowsBackgroundWork(paneText: string): boolean {
  return /· \d+ (?:shells?|tasks?|agents?) still running\b/.test(paneText)
    || paneText.split('\n').slice(-4).some((line) => /· \d+ (?:shells?|tasks?|agents?)\s*$/.test(line));
}
