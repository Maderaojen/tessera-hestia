import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bashOutput } from '../../src/providers/claude-bash.js';
import { claudeAdapter, claudeMessagesFromRecords } from '../../src/providers/claude.js';
import { reconcileSends } from '../../src/sync/delivery.js';

// A real transcript (Claude Code 2.1.325, isolated tmux, 2026-11-19), cut
// down to its user/assistant/system records: `! echo hello-bang` typed at
// the idle prompt, its output, and the model's answer to it
// (providers/claude-bash.ts says what each record is).
const fixture = path.join(import.meta.dirname, '../fixtures/bash-mode/claude.bang-command.2.1.325.jsonl');

describe('claudeAdapter — ! commands', () => {
  it('reads the command as the turn it opened, as it was typed, and its output on that turn rather than as something said', async () => {
    const turns = await claudeAdapter.parseTurns(fixture);
    expect(turns.map((turn) => turn.user.text)).toEqual(['! echo hello-bang']);
    expect(turns[0]!.user.shellOutput).toEqual({ stdout: 'hello-bang', stderr: '' });
    expect(turns[0]!.assistant.text).toMatch(/hello-bang/);
    const texts = (await claudeAdapter.parseMessages(fixture)).map((message) => message.text);
    expect(texts.some((text) => text.includes('<bash-'))).toBe(false);
  });

  it('confirms the send of a ! command instead of flagging it as possibly undelivered', async () => {
    const messages = await claudeAdapter.parseMessages(fixture);
    const sentAt = messages[0]!.ts!;
    const sends = [{ text: '! echo hello-bang', at: sentAt, flagged: false }];
    // Long past the echo timeout: still confirmed, not flagged.
    expect(reconcileSends(sends, messages, Date.parse(sentAt) + 120_000)).toEqual([]);
  });

  it('reads both streams of an output record, and leaves output with no command before it alone', () => {
    expect(bashOutput('<bash-stdout>a\nb</bash-stdout><bash-stderr>oops</bash-stderr>')).toEqual({ stdout: 'a\nb', stderr: 'oops' });
    expect(bashOutput('hello')).toBeNull();
    const user = (content: string, uuid: string) => ({ type: 'user', uuid, timestamp: '2026-12-03T10:00:00.000Z', message: { role: 'user', content } });
    const messages = claudeMessagesFromRecords([user('hi', 'a'), user('<bash-stdout>stray</bash-stdout><bash-stderr></bash-stderr>', 'b')], false);
    expect(messages.map((message) => [message.text, message.shellOutput])).toEqual([['hi', undefined]]);
  });

  it('gives back the characters the transcript escaped (2.1.335 writes > as &gt;)', () => {
    // Shape from a real 2.1.335 record: `==&gt; 對齊 origin/main` for `==> 對齊 origin/main`.
    expect(bashOutput('<bash-stdout>a &lt;b&gt;</bash-stdout><bash-stderr>==&gt; 對齊 origin/main</bash-stderr>')).toEqual({ stdout: 'a <b>', stderr: '==> 對齊 origin/main' });
    expect(bashOutput('<bash-stdout>&amp;lt; &quot;x&quot; &#39;y&#39;</bash-stdout><bash-stderr></bash-stderr>')).toEqual({ stdout: '&lt; "x" \'y\'', stderr: '' });
  });

  it('sees the turn over once the answer is written', async () => {
    expect(await claudeAdapter.openTurnAtEnd!(fixture)).toBeNull();
  });
});
