import type { ShellOutput } from '../contract/sessions.js';
import { bangAsTyped } from './bang-command.js';

// Claude Code's `!` commands (bash mode) as its transcript records them
// (verified 2.1.316 and 2.1.325, 2026-11-19; cli-version-alignment.md;
// sample in test/fixtures/bash-mode/):
// - the command: a user record `<bash-input>X</bash-input>`, X being what
//   was typed after the `!` ("! ls" is " ls").
// - its output: the next user record, `<bash-stdout>…</bash-stdout>
//   <bash-stderr>…</bash-stderr>`.
// - then (2.1.325) the model answers it, like any message.
// - the command's record is written once it has run, with the time it was
//   typed (2.1.332, 2026-12-02: a 12 s command typed at :36.455 written at
//   :47.5, its output at :48.812). Typed while a reply is being written it
//   is queued like a message, the queue's `enqueue` naming X without the
//   `!`; after the reply a `dequeue`, and the record written once it has
//   run, with the time it started (claude.ts claudeQueuedPrompts).
// - the streams are XML-escaped (2.1.335, 2026-12-07: `==>` recorded as
//   `==&gt;`, `<` as `&lt;`); they are read back to what was printed.
//   Whether `&` itself is escaped wasn't seen in a record (cli-version-
//   alignment.md says 待重驗); `&amp;` is read back too.
// So the command is the person's turn, read as they typed it ("! ls"), and
// the output is not something they said: it is kept on that turn
// (UserMessage.shellOutput), to be shown under the command.

const BASH_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>$/;
const OUTPUT_PREFIXES = ['<bash-stdout>', '<bash-stderr>'];

/** What followed the `!` (" ls" for "! ls"), when the text is a `!` command's record; else null. */
export function bashInput(text: string): string | null {
  return BASH_INPUT.exec(text.trim())?.[1] ?? null;
}

/** The command as it was typed ("! ls"), when the text is a `!` command's record; else null. */
export function bashCommandAsTyped(text: string): string | null {
  const command = bashInput(text);
  return command === null ? null : bangAsTyped(command);
}

/** Whether the text is a `!` command's output record. */
export function isBashOutput(text: string): boolean {
  const head = text.trimStart();
  return OUTPUT_PREFIXES.some((prefix) => head.startsWith(prefix));
}

const ESCAPED: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'" };
// One pass, so `&amp;lt;` becomes `&lt;` and not `<`.
const unescape = (text: string): string => text.replace(/&(?:lt|gt|amp|quot|#39|apos);/g, (entity) => ESCAPED[entity]!);

const STREAM = (name: string) => new RegExp(`<bash-${name}>([\\s\\S]*?)</bash-${name}>`);

/** A `!` command's output record read into its two streams; null when the text is not one. */
export function bashOutput(text: string): ShellOutput | null {
  if (!isBashOutput(text)) return null;
  return { stdout: unescape(STREAM('stdout').exec(text)?.[1] ?? ''), stderr: unescape(STREAM('stderr').exec(text)?.[1] ?? '') };
}
