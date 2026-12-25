import * as multiplexer from '../multiplexer/index.js';

// The terminal as a CLI left it when it ended (the user: 「CLI 結束時保留
// 最後畫面」, after an /exit's error could not be found: the screen was
// cleared once Hestia continued the conversation). Read off its pane the
// moment the exit is noticed (polling/liveness.ts), before
// anything is launched into the pane: what a CLI prints on its way out —
// an error, a hook's complaint, "Resume this session with" — lands on the
// pane's normal screen, its own full-screen view already gone (Claude Code
// 2.1.319, isolated tmux 2026-11-09). Kept on the ended conversation
// (ConversationSegment.exitScreen) and served only to the user's own login
// (routes/exit-screen.ts): a terminal can show anything, secrets included.
// To remove: this file, the route, the segment field, the summary's
// exitScreenAt and the web's features/exit-screen/.

export type ExitScreen = { at: string; text: string };

/** How much of the pane is kept: its last lines, at most this many characters. */
export const EXIT_SCREEN_TUNING = { lines: 200, chars: 20_000 } as const;

/** The pane's text as kept: blank lines around it and trailing spaces gone, the last lines that fit; null when nothing is on it. */
export function exitScreenText(raw: string): string | null {
  const lines = raw.replace(/\r/g, '').split('\n').map((line) => line.replace(/\s+$/, ''));
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines.at(-1) === '') lines.pop();
  if (!lines.length) return null;
  let kept = lines.slice(-EXIT_SCREEN_TUNING.lines);
  while (kept.length > 1 && kept.join('\n').length > EXIT_SCREEN_TUNING.chars) kept = kept.slice(1);
  const text = kept.join('\n');
  return text.length > EXIT_SCREEN_TUNING.chars ? text.slice(-EXIT_SCREEN_TUNING.chars) : text;
}

/** The pane as the CLI left it, or null when it can't be read (never blocks ending the conversation). */
export async function captureExitScreen(tmuxName: string, now = new Date()): Promise<ExitScreen | null> {
  const raw = await multiplexer.readScreen(tmuxName, { history: EXIT_SCREEN_TUNING.lines }).catch(() => null);
  const text = raw === null ? null : exitScreenText(raw);
  return text ? { at: now.toISOString(), text } : null;
}
