// Typing into a session's pane for the tmux multiplexer (ADR 0079): keys,
// literal text, text submitted with Enter, and pastes (through a tmux
// buffer fed on stdin). Run through run.ts.
import type { ControlKey } from '../../contract/sessions.js';
import type { EditKey, ScrollKey } from '../types.js';
import { serverOf, tmux, tmuxFor, tmuxWithInput } from './run.js';

// Pause between typed text and its Enter when the caller names none: shell
// command lines, and runtimes that haven't measured their own
// (RuntimeDriver.submitDelayMs). Harmless where it isn't needed.
export const DEFAULT_SUBMIT_DELAY_MS = 100;

export async function sendKey(target: string, key: ControlKey | ScrollKey): Promise<void> {
  await tmuxFor(target, ['send-keys', '-t', target, key]);
}

/** Several edit keys in one send-keys, pressed in order. */
export async function sendEditKeys(target: string, keys: readonly EditKey[]): Promise<void> {
  if (keys.length === 0) return;
  await tmuxFor(target, ['send-keys', '-t', target, ...keys]);
}

/**
 * send-keys commands that type `text` exactly: literally (-l), with the
 * `;`s it ends in sent by their byte (-H 3b, tmux 3.0+) so that no argument
 * ends in one (tmuxArgv) — `find . -exec rm {} \;` included.
 */
export function literalKeys(target: string, text: string): string[][] {
  const body = text.replace(/;+$/, '');
  const semicolons = text.length - body.length;
  return [
    ...(body ? [['send-keys', '-t', target, '-l', '--', body]] : []),
    ...(semicolons ? [['send-keys', '-t', target, '-H', ...Array<string>(semicolons).fill('3b')]] : []),
  ];
}

export async function typeLiteral(target: string, text: string): Promise<void> {
  for (const args of literalKeys(target, text)) await tmuxFor(target, args);
}

// Types `text` into the pane as literal characters (no tmux key-name
// interpretation, e.g. a literal "Enter" substring in the text is never
// read as the Enter key), then sends a real Enter keypress as a separate,
// non-literal call to submit it. Splitting these two steps matters for TUIs
// whose input box treats an embedded newline as "insert newline" rather
// than "submit".
// The pause in between gives a TUI one input cycle to consume the text
// before it is submitted (see RuntimeDriver.submitDelayMs).
// tmux refuses a command over about 16 KB ("command too long"; tmux 3.4:
// about 5,400 Chinese characters), so longer text goes in as one bracketed
// paste through stdin instead (pasteText). Not typed in pieces: Claude Code
// takes each piece for a paste of its own and joins them with blank lines.
export async function sendText(target: string, text: string, submitDelayMs = DEFAULT_SUBMIT_DELAY_MS): Promise<void> {
  if (Buffer.byteLength(text) > SEND_KEYS_MAX_BYTES) {
    await pasteText(target, text, submitDelayMs);
    return;
  }
  if (text.length > 0) {
    await typeLiteral(target, text);
    await sleep(submitDelayMs);
  }
  await tmuxFor(target, ['send-keys', '-t', target, 'Enter']);
}

export const SEND_KEYS_MAX_BYTES = 8 * 1024;

/**
 * Puts `text` into the pane as one bracketed paste, then submits it (Enter
 * after `submitDelayMs`). The text goes to a uniquely named tmux buffer
 * through stdin — never through argv, which caps one argument's length —
 * and `paste-buffer -d` deletes the buffer once pasted.
 */
export async function pasteText(target: string, text: string, submitDelayMs = DEFAULT_SUBMIT_DELAY_MS): Promise<void> {
  await pasteLiteral(target, text);
  await sleep(submitDelayMs);
  await tmuxFor(target, ['send-keys', '-t', target, 'Enter']);
}

/**
 * Puts `text` into the pane as one paste, the way a terminal pastes, and
 * nothing more: bracketed (`-p`) when the program asked for it (zsh, bash
 * 5.1+, Claude's input box: the lines wait for Enter), otherwise each line
 * break becomes a carriage return (tmux's default), so each line runs as
 * it would typed (bash 3.2, a REPL). See pasteText for the buffer.
 */
export async function pasteLiteral(target: string, text: string): Promise<void> {
  const buffer = `hestia-paste-${process.pid}-${pasteCounter++}`;
  // Buffers belong to a server: load it where the pane is.
  const socket = await serverOf(target);
  await tmuxWithInput(socket ? ['-L', socket, 'load-buffer', '-b', buffer, '-'] : ['load-buffer', '-b', buffer, '-'], text);
  try {
    await tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', target], socket);
  } catch (err) {
    await tmux(['delete-buffer', '-b', buffer], socket).catch(() => undefined);
    throw err;
  }
}

let pasteCounter = 0;

// Types `text` as literal characters without submitting it, e.g. the
// number of a menu option (a bare digit picks it, see CONTROL_KEYS).
export async function typeText(target: string, text: string): Promise<void> {
  await typeLiteral(target, text);
}

/** A pause (the global timer, so tests' fake timers drive it). */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
