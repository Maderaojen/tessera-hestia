import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import { captureAtBottom } from './paneScroll.js';

// Reading and emptying the running CLI's own input box, through the
// runtime's verified reading (RuntimeDriver.inputBox). Only the runtimes
// that have one are read; the others are typed into as before.

type BoxRuntime = RuntimeDriver & { inputBox: NonNullable<RuntimeDriver['inputBox']> };

export function readsInputBox(runtime: RuntimeDriver | undefined): runtime is BoxRuntime {
  return !!runtime?.inputBox;
}

/**
 * What is typed in the CLI's input box: '' for nothing, null when the box
 * isn't on screen or the pane can't be read. Brought back to the bottom
 * first when the view was scrolled (the box stays pinned there, but a
 * capture with attributes is taken of what is shown).
 */
export async function readInputBox(tmuxName: string, runtime: BoxRuntime): Promise<string | null> {
  try {
    await captureAtBottom(tmuxName, runtime);
    return runtime.inputBox.read(await multiplexer.readScreen(tmuxName, { ansi: true }));
  } catch {
    return null;
  }
}

// The CLI redraws its box within a frame or two of a key.
const CLEAR_SETTLE_MS = 150;
const CLEAR_ROUNDS = 3;

/**
 * Empties a box holding `text` with the runtime's keys, reading it again
 * after each round; true once it reads empty.
 */
export async function clearInputBox(tmuxName: string, runtime: BoxRuntime, text: string): Promise<boolean> {
  for (let round = 0; round < CLEAR_ROUNDS; round += 1) {
    await multiplexer.sendEditKeys(tmuxName, runtime.inputBox.clearKeys(text));
    await sleep(CLEAR_SETTLE_MS);
    const box = await readInputBox(tmuxName, runtime);
    if (box === '') return true;
    if (box === null) return false;
  }
  return false;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
