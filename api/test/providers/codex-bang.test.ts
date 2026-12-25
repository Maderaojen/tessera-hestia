import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexBangCommand } from '../../src/providers/codex-bash.js';
import { codexAdapter } from '../../src/providers/codex.js';
import { reconcileSends } from '../../src/sync/delivery.js';

// A real rollout (Codex 0.163.0, 2026-10-19), cut down to the three records
// of one `!ls` typed at the idle prompt: its turn's task_started, the user
// record Codex writes for it — `<user_shell_command>` with the command
// (without the `!`) and its result — and task_complete (no reply).
const fixture = path.join(import.meta.dirname, '../fixtures/bash-mode/codex.bang-command.0.163.0.jsonl');

describe('codexAdapter — ! commands', () => {
  it('reads the command as the turn it opened, as it was typed, with its output on that turn', async () => {
    const messages = await codexAdapter.parseMessages(fixture);
    expect(messages).toEqual([{ role: 'user', text: '!ls', ts: '2026-10-19T09:28:45.193Z', shellOutput: { stdout: '2026\n', stderr: '' } }]);
    expect(await codexAdapter.parseTurnStarts!(fixture)).toEqual(['2026-10-19T09:28:45.121Z']);
  });

  // The 「可能未送達」 on a `!` command that went in (docs/plans/chat-notices.md
  // 步驟 3): its record never matched the text sent until it was read back
  // as typed.
  it('confirms the send of a ! command instead of flagging it as possibly undelivered', async () => {
    const messages = await codexAdapter.parseMessages(fixture);
    const turnStarts = await codexAdapter.parseTurnStarts!(fixture);
    const sentAt = '2026-10-19T09:28:45.000Z';
    const sends = [{ text: '!ls', at: sentAt, flagged: false }];
    expect(reconcileSends(sends, messages, Date.parse(sentAt) + 120_000, undefined, turnStarts)).toEqual([]);
  });
});

describe('codexBangCommand', () => {
  it('keeps the command as typed, a space after the ! too, and the output after its Output: line', () => {
    expect(codexBangCommand('<user_shell_command>\n<command>\n git status\n</command>\n<result>\nExit code: 1\nDuration: 0.1 seconds\nOutput:\nfatal: no\n\n</result>\n</user_shell_command>'))
      .toEqual({ typed: '! git status', output: { stdout: 'fatal: no\n', stderr: '' } });
  });

  it('reads a record without a result, and nothing else as one', () => {
    expect(codexBangCommand('<user_shell_command>\n<command>\nls\n</command>\n</user_shell_command>')).toEqual({ typed: '!ls', output: null });
    expect(codexBangCommand('please run <user_shell_command> for me')).toBeNull();
    expect(codexBangCommand('<user_shell_command>\n<command>\n \n</command>\n</user_shell_command>')).toBeNull();
  });
});
