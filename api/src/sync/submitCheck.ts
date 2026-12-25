import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import { readInputBox, readsInputBox, sleep } from './inputBox.js';

// A pasted send whose Enter the CLI lost. Claude Code 2.1.316 can still be
// taking in a paste that holds an image path when the Enter after it
// arrives, and drops that Enter: the text stays in its box, nothing reaches
// the transcript, and the send waits there for good (four sends with
// uploads on 2026-11-02/03; reproduced in an isolated tmux, and a second
// Enter sent it). So after a paste the box is watched for a while, and
// whenever it holds the text, Enter is pressed again. An Enter on an empty
// box does nothing, so one too many is harmless.
//
// An empty box right after the paste proves nothing: the CLI draws the
// paste only after a moment (an isolated tmux showed the bare hint 100 ms
// after a paste of five image paths; on a busy host it takes longer, and a
// check that stopped at the first empty reading missed a held send on
// 2026-11-03). So the send counts as taken only once the text was seen in
// the box and then gone; never seen there, it is taken once the window ends.

export const SUBMIT_CHECK = {
  /** Between two readings of the box. */
  intervalMs: 250,
  /** How long the box is watched. */
  windowMs: 3_000,
  /** Enters pressed at most. */
  maxEnters: 2,
  /** Between two Enters: a moment for the CLI to take one. */
  enterGapMs: 750,
} as const;

export type SubmitCheck =
  /** The text was seen in the box and then gone, or never seen there. */
  | { kind: 'submitted'; enters: number }
  /** Still in the box at the end. */
  | { kind: 'held'; enters: number }
  /** The box can't be read (no reading for this runtime, or never on screen). */
  | { kind: 'unread'; enters: 0 };

/**
 * After `text` was pasted and Enter pressed: watches the CLI's box, pressing
 * Enter again while it holds the text (SUBMIT_CHECK). `enters` is how many
 * extra Enters it took.
 */
export async function confirmSubmitted(tmuxName: string, runtime: RuntimeDriver | undefined, text: string): Promise<SubmitCheck> {
  if (!readsInputBox(runtime)) return { kind: 'unread', enters: 0 };
  const { intervalMs, windowMs, maxEnters, enterGapMs } = SUBMIT_CHECK;
  let enters = 0;
  let seen = false;
  let read = false;
  let holding = false;
  let lastEnterAt = 0;
  for (let elapsed = intervalMs; elapsed <= windowMs; elapsed += intervalMs) {
    await sleep(intervalMs);
    const box = await readInputBox(tmuxName, runtime);
    if (box === null) continue;
    read = true;
    holding = runtime.inputBox.holdsCancelled(box, text);
    if (!holding) {
      if (seen) return { kind: 'submitted', enters };
      continue;
    }
    seen = true;
    if (enters < maxEnters && elapsed - lastEnterAt >= enterGapMs) {
      await multiplexer.sendKey(tmuxName, 'Enter');
      enters += 1;
      lastEnterAt = elapsed;
    }
  }
  if (!read) return { kind: 'unread', enters: 0 };
  return holding ? { kind: 'held', enters } : { kind: 'submitted', enters };
}
