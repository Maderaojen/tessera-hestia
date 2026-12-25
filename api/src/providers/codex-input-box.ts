// Where Codex CLI's input box is on screen: the last "› " line among the
// screen's last few, that isn't a numbered menu option ("› 1. Yes"; the
// trust and update menus number theirs, the login screen uses "> "). Same
// captures as its two readers (codex-cli.ts readCodexInputReady,
// codex-outside.ts readCodexInputEmpty): 0.157.1 to 0.163.0.

const LOOKBACK_LINES = 6;

/**
 * The box's row and the end of the screen (after its last non-blank line),
 * from a pane's plain lines without trailing spaces; null when there is no box.
 */
export function findCodexInputBox(lines: readonly string[]): { at: number; end: number } | null {
  let end = lines.length;
  while (end > 0 && lines[end - 1] === '') end -= 1;
  for (let at = end - 1; at >= Math.max(0, end - LOOKBACK_LINES); at -= 1) {
    if (/^›(?: |$)/.test(lines[at]!)) return /^›\s*\d+\.\s/.test(lines[at]!) ? null : { at, end };
  }
  return null;
}
