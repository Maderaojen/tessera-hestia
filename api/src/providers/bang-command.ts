import type { ShellOutput } from '../contract/sessions.js';

// A `!` command as a CLI's transcript records it, read back to what the
// person typed, for every CLI that records one (claude-bash.ts: Claude
// Code's `<bash-input>`; codex-bash.ts: Codex's `<user_shell_command>`).
// The send was `!X`; the record names only X. Read back as `!X`, the
// command is the person's turn as they typed it (shown so, and matched by
// the delivery check, sync/delivery.ts sameText), and its output rides on
// that turn (Msg.shellOutput), never something they said.

export type RecordedBangCommand = { typed: string; output: ShellOutput | null };

/** The command as it was typed (`!` and what followed it); null for an empty one. */
export function bangAsTyped(command: string): string | null {
  return command.trim() ? `!${command}` : null;
}
