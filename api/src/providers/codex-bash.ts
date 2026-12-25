import { bangAsTyped, type RecordedBangCommand } from './bang-command.js';

// Codex's `!` commands as its rollout records them (verified 0.163.0 on a
// real rollout, 2026-12-14; cli-version-alignment.md; sample in
// test/fixtures/bash-mode/codex.bang-command.0.163.0.jsonl): one user
// message, written once the command has run, after the turn's task_started
// and before its task_complete (no reply):
//
//   <user_shell_command>
//   <command>
//   X
//   </command>
//   <result>
//   Exit code: 0
//   Duration: 0.0654 seconds
//   Output:
//   …
//   </result>
//   </user_shell_command>
//
// X is what followed the `!`. Unlike Claude Code's (claude-bash.ts) the
// output is one stream in the same record, not split into stdout and
// stderr: it is kept as stdout. Whether Codex escapes `<` in it wasn't
// seen in a record (cli-version-alignment.md: 待重驗).

const RECORD = /^<user_shell_command>\n<command>\n([\s\S]*?)\n<\/command>\n(?:<result>\n([\s\S]*?)\n?<\/result>\n?)?<\/user_shell_command>$/;
const OUTPUT = /(?:^|\n)Output:\n([\s\S]*)$/;

/** A Codex `!` command's record read back as typed, with its output; null when the text is not one. */
export function codexBangCommand(text: string): RecordedBangCommand | null {
  const match = RECORD.exec(text.trim());
  if (!match) return null;
  const typed = bangAsTyped(match[1]!);
  if (!typed) return null;
  const result = match[2];
  const output = result === undefined ? null : { stdout: OUTPUT.exec(result)?.[1] ?? '', stderr: '' };
  return { typed, output };
}
