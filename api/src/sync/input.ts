import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';

// Typed text reaches the CLI in pieces of about 1 KB, and Claude Code takes
// each quick piece for a paste of its own: a piece ending inside a file
// path split the path, the rest of the message went before it, and the
// send looked undelivered (Claude Code 2.1.316, 2026-11-02, a message with
// eight upload paths; the same text pasted at once arrives whole). So any
// text that could reach that size, or spans lines, goes in as one paste.
const TYPED_MAX_BYTES = 512;

/** Whether `text` goes in as one bracketed paste rather than typed. */
export function pastesText(runtime: RuntimeDriver | undefined, text: string): boolean {
  // A slash command is always typed, so the CLI reads it as a command.
  if (text.startsWith('/')) return false;
  return runtime?.textInput === 'paste' || text.includes('\n') || Buffer.byteLength(text) > TYPED_MAX_BYTES;
}

/** The last word starts with `@` (a file the CLI's own list would complete). */
export function endsInMention(text: string): boolean {
  return /(^|\s)@\S*$/.test(text);
}

/**
 * Types text into a running CLI and submits it, pausing in between for as
 * long as that runtime says its input box needs. Without a known runtime
 * (or one that hasn't measured it) tmux's shared default applies. Text
 * that spans lines or is long, and any text for a runtime whose input box
 * wants it (RuntimeDriver.textInput), goes in as one bracketed paste
 * (pastesText). A message ending in an `@word` gets a space after it for
 * a CLI whose file list would otherwise take the Enter
 * (RuntimeDriver.closesTrailingMention).
 */
export function sendRuntimeText(tmuxName: string, runtime: RuntimeDriver | undefined, given: string): Promise<void> {
  const text = runtime?.closesTrailingMention && endsInMention(given) ? `${given} ` : given;
  const send = pastesText(runtime, text) ? multiplexer.submitPasted : multiplexer.submitText;
  return runtime?.submitDelayMs === undefined
    ? send(tmuxName, text)
    : send(tmuxName, text, runtime.submitDelayMs);
}

/**
 * The key the stop button sends to interrupt a reply. A runtime's verified
 * interruptReply when it has one. For one without (a record whose
 * runtime is unknown) the button has always sent Escape; that is
 * kept rather than turning stop into an error, but it is unverified — the
 * one place that still assumes Claude's key.
 */
export function stopKeyFor(runtime: RuntimeDriver | undefined): 'Escape' {
  return runtime?.interruptReply ?? UNVERIFIED_STOP_KEY;
}

const UNVERIFIED_STOP_KEY = 'Escape';
