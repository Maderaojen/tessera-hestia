/**
 * A menu a CLI shows at launch that no driver's catalog lists (ADR 0046 決策
 * 8): read by its shape alone, so a screen a new CLI version (or a new
 * setting) brings can still be answered from the chat, without a code
 * change. Only ever offered to the user (launch-screen-policy.ts): the app
 * can't know what an option does, so it never picks one.
 *
 * The shape, as every CLI's menus so far draw it: the screen ends with a
 * key-hint line ("Enter to confirm · Esc to cancel", "↑/↓ Navigate · enter
 * Select"), and right above it a block of option rows, exactly one of them
 * under the cursor. Numbered options may also stand apart, each with a
 * line of its own under it, set in from its label (Codex's sign-in). The
 * question is what stands above the options, up to the last full-width rule.
 */

export type UnlistedMenu = { question: string; options: string[]; selected: string | null };

const HINT = /\b(?:enter|return)\b.*\b(?:confirm|select|choose|continue)\b|\besc\b.*\b(?:cancel|back|exit|skip)\b|↑\s*\/?\s*↓/i;
const CURSOR = /^(?:❯|›|>|▶)\s*/;
const NUMBERED = /^(\s*(?:[❯›>▶]\s*)?(\d+)\.\s+)\S/;
const NUMBER = /^\d+\.\s*/;
const RULE = /^\s*[─━═-]{8,}\s*$/;
// A status bar drawn right-aligned under a menu (Agy), not part of it.
const RIGHT_ALIGNED = /^ {10,}\S/;
const MAX_OPTIONS = 9;
const MAX_LABEL = 120;
const MAX_QUESTION_LINES = 12;

type OptionRows = { start: number; rows: string[] };

/** The block of rows right above the hints, every one an option. */
function rowsTogether(lines: readonly string[], end: number): OptionRows {
  let start = end;
  while (start > 0 && lines[start - 1]!.trim() !== '' && !RULE.test(lines[start - 1]!)) start -= 1;
  return { start, rows: lines.slice(start, end + 1) };
}

/** Numbered options counting down to 1 above the hints, with blank lines or lines set in from their labels between them. */
function rowsApart(lines: readonly string[], end: number): OptionRows | null {
  const rows: string[] = [];
  let deepest = Infinity;
  for (let at = end; at >= 0; at -= 1) {
    const line = lines[at]!;
    if (line.trim() === '') continue;
    const option = NUMBERED.exec(line);
    if (!option) {
      deepest = Math.min(deepest, line.search(/\S/));
      if (RULE.test(line)) return null;
      continue;
    }
    // What was under it has to be set in from its label.
    if (deepest < option[1]!.length) return null;
    deepest = Infinity;
    if (rows.length && Number(option[2]) !== Number(NUMBERED.exec(rows[0]!)![2]) - 1) return null;
    rows.unshift(line);
    if (Number(option[2]) === 1) return { start: at, rows };
    if (rows.length > MAX_OPTIONS) return null;
  }
  return null;
}

function label(line: string): string {
  return line.trim().replace(CURSOR, '').replace(NUMBER, '').trim();
}

export function readUnlistedMenu(paneText: string): UnlistedMenu | null {
  const lines = paneText.split('\n').map((line) => line.replace(/\s+$/, ''));
  let end = lines.length - 1;
  while (end >= 0 && (lines[end]!.trim() === '' || RIGHT_ALIGNED.test(lines[end]!))) end -= 1;
  // One or two hint lines last.
  let hints = 0;
  while (end >= 0 && hints < 2 && HINT.test(lines[end]!) && !CURSOR.test(lines[end]!.trim())) { end -= 1; hints += 1; }
  if (!hints) return null;
  while (end >= 0 && lines[end]!.trim() === '') end -= 1;
  // The option rows: the block right above the hints.
  const { start, rows } = rowsApart(lines, end) ?? rowsTogether(lines, end);
  if (rows.length < 2 || rows.length > MAX_OPTIONS) return null;
  const marked = rows.filter((row) => CURSOR.test(row.trim()));
  if (marked.length !== 1) return null;
  const options = rows.map(label);
  if (options.some((option) => !option || option.length > MAX_LABEL) || new Set(options).size !== options.length) return null;
  // The question: up to the last rule above the options.
  let top = start - 1;
  while (top >= 0 && !RULE.test(lines[top]!) && start - top <= MAX_QUESTION_LINES) top -= 1;
  const question = lines.slice(top + 1, start).map((line) => line.trim()).join('\n').replace(/\n{2,}/g, '\n\n').trim();
  return { question, options, selected: label(marked[0]!) };
}
