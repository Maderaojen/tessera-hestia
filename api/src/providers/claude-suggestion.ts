import { findClaudeInputBox } from './claude-input-box.js';
import { runsOf, stripAnsi, type Run } from './pane-ansi.js';

// Claude Code's prompt suggestion: after a reply it may guess the user's
// next message and draw it inside the empty input box as dim ghost text.
// Verified against Claude Code 2.1.296 by capturing real panes with
// `tmux capture-pane -e` (api/test/fixtures/cli-suggestion):
//
//   ────────────────────────────            the box's top rule
//   ❯\u00a0\e[2mrun hello.py\e[0m           the suggestion, SGR 2 (dim)
//   ────────────────────────────            the closing rule
//
// Without `-e` it reads "❯ run hello.py", exactly like text the user typed
// there, so it can only be told apart from a capture that keeps attributes.
// Typed text is drawn without SGR 2; so is the part a user typed before
// Claude's own dim completion of a slash command ("/com" + dim "pact"),
// which is why any non-dim text means "not a suggestion". Before a
// conversation's first message the same spot holds a dim placeholder
// (`Try "how do I log an error?"`), which isn't one either.
//
// Accepting it in the CLI (Tab or →) only fills the input box; Enter on the
// empty box doesn't submit it; typing replaces it (2.1.296, isolated tmux).
// The app never presses any of those: it offers the text in its own
// composer instead.

// Placeholders Claude Code draws dim in the same spot (2.1.296 bundle:
// `Try "${example}"`, and the queued-message hints).
const PLACEHOLDERS = [/^Try ".*"$/, /^Press (?:up|Enter) to /];
const MAX_LENGTH = 2000;

// A dim-only line's text, '' for a blank one, null as soon as anything on
// it isn't dim.
function dimText(runs: Run[]): string | null {
  let text = '';
  for (const run of runs) {
    if (!run.dim && run.text.replace(/[\s\u00a0]/g, '') !== '') return null;
    if (run.dim) text += run.text;
  }
  return text;
}

const WIDE = /[⺀-鿿豈-﫿＀-￯]/;

/**
 * The suggestion Claude Code shows in its empty input box, from a capture
 * taken with attributes (`capture-pane -e`); null when the box is empty,
 * holds typed text (even partly), holds a placeholder, or isn't on screen.
 */
export function readClaudeSuggestion(ansiPane: string): string | null {
  const raw = ansiPane.split('\n');
  const box = findClaudeInputBox(raw.map(stripAnsi));
  if (!box) return null;
  const { at, closing } = box;

  let dim = runsOf(raw[at - 1]!, false).dimAtEnd;
  const parts: string[] = [];
  for (let i = at; i < closing; i += 1) {
    const { runs, dimAtEnd } = runsOf(raw[i]!, dim);
    dim = dimAtEnd;
    if (i === at) {
      // Drop the marker and the one space after it, whatever their state.
      const marker = runs.findIndex((run) => run.text.includes('❯'));
      if (marker === -1) return null;
      const rest = runs[marker]!.text.slice(runs[marker]!.text.indexOf('❯') + 1).replace(/^[ \u00a0]/, '');
      runs.splice(0, marker + 1, ...(rest ? [{ text: rest, dim: runs[marker]!.dim }] : []));
    }
    const text = dimText(runs);
    if (text === null) return null;
    if (text.trim()) parts.push(text.replace(/\u00a0/g, ' ').trim());
  }
  // A long one wraps inside the box: CJK text mid-sentence, anything else
  // at a space (unverified: no wrapped suggestion has been captured yet).
  const suggestion = parts.reduce((joined, part) => {
    if (!joined) return part;
    return WIDE.test(joined.at(-1)!) && WIDE.test(part[0]!) ? joined + part : `${joined} ${part}`;
  }, '');
  if (!suggestion || PLACEHOLDERS.some((pattern) => pattern.test(suggestion))) return null;
  return suggestion.slice(0, MAX_LENGTH);
}

/**
 * Whether Claude Code's input box holds no typed text, from a capture with
 * attributes (`capture-pane -e`): blank, or only dim text (a suggestion, a
 * placeholder). false as soon as any of it isn't dim; null when the box
 * isn't on screen. Read the way readClaudeSuggestion reads the box
 * (2.1.310 captures, test/fixtures/outside-panes/).
 */
export function readClaudeInputEmpty(ansiPane: string): boolean | null {
  const raw = ansiPane.split('\n');
  const box = findClaudeInputBox(raw.map(stripAnsi));
  if (!box) return null;
  const { at, closing } = box;
  let dim = runsOf(raw[at - 1]!, false).dimAtEnd;
  for (let i = at; i < closing; i += 1) {
    const { runs, dimAtEnd } = runsOf(raw[i]!, dim);
    dim = dimAtEnd;
    if (i === at) {
      const marker = runs.findIndex((run) => run.text.includes('❯'));
      if (marker === -1) return null;
      const rest = runs[marker]!.text.slice(runs[marker]!.text.indexOf('❯') + 1);
      runs.splice(0, marker + 1, ...(rest ? [{ text: rest, dim: runs[marker]!.dim }] : []));
    }
    if (dimText(runs) === null) return false;
  }
  return true;
}
