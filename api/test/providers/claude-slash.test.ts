import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeAdapter } from '../../src/providers/claude.js';

// Real transcripts (Claude Code 2.1.319, isolated tmux, 2026-11-09), cut
// down and scrubbed (providers/claude-slash.ts says what each record is):
// - local-panel-prompt-skill: /context and /model (system records), /config
//   (user records after a caveat), then a custom command `/hi 一號` that
//   prompts the model, then the skill /simplify with 「只回：三」 sent while
//   it ran (taken into its turn).
// - compact-then-queued: a turn, /compact at the idle prompt (a plain
//   "/compact" record ahead of its own), 「只回：二」 sent while it
//   compacted (queued, then its own turn).
const FIXTURES = path.join(import.meta.dirname, '../fixtures/slash-commands');
const commands = path.join(FIXTURES, 'claude.local-panel-prompt-skill.2.1.319.jsonl');
const compact = path.join(FIXTURES, 'claude.compact-then-queued.2.1.319.jsonl');

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-slash-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('claudeAdapter — slash commands', () => {
  it('reads a command that prompts the model as the turn it opened, as it was typed', async () => {
    const turns = await claudeAdapter.parseTurns(commands);
    expect(turns.map((turn) => turn.user.text)).toEqual(['/hi 一號', '/simplify']);
    expect(turns[0]!.assistant.text).toMatch(/^嗨 一號/);
  });

  it('keeps a message sent while a skill ran in that turn, after the command', async () => {
    const messages = (await claudeAdapter.parseMessages(commands)).map((message) => message.text.split('\n')[0]);
    expect(messages).toEqual(['/hi 一號', '嗨 一號', '/simplify', '三']);
    expect(await claudeAdapter.parseFollowUps!(commands)).toEqual([expect.objectContaining({ text: '只回：三' })]);
  });

  it('never reads a command the CLI runs itself as conversation', async () => {
    const texts = (await claudeAdapter.parseMessages(commands)).map((message) => message.text);
    expect(texts.some((text) => /\/(context|model|config)\b|local-command/.test(text))).toBe(false);
  });

  it('reads /compact and its echo as no message; what was sent while it ran is a turn of its own', async () => {
    const turns = await claudeAdapter.parseTurns(compact);
    expect(turns.map((turn) => turn.user.text)).toEqual(['只回：一', '只回：二']);
    expect(turns[1]!.assistant.text).toMatch(/^二/);
    expect(await claudeAdapter.parseFollowUps!(compact)).toEqual([]);
  });

  it('knows a turn is going on while a command that prompts the model is answered', async () => {
    const lines = (await readFile(commands, 'utf8')).trim().split('\n');
    // Cut where the model has begun answering /simplify (its first tool call).
    const command = lines.findIndex((line) => line.includes('<command-name>/simplify</command-name>'));
    const upTo = lines.findIndex((line, index) => index > command && line.includes('"stop_reason": "tool_use"'));
    const file = path.join(dir, 'running.jsonl');
    await writeFile(file, lines.slice(0, upTo + 1).join('\n') + '\n');
    expect(await claudeAdapter.openTurnAtEnd!(file)).toMatchObject({ openedBy: 'user' });
  });
});

// A command the CLI runs itself writes no reply: its output record is the
// end of it. The poller ends the turn of such a send there, rather than wait
// for a reply that never comes (and show the stuck hint 30 s later).
describe('claudeAdapter.parseLocalCommandEnds', () => {
  it('gives each command the CLI ran itself, at its output record; none for a command that prompts the model', async () => {
    expect(await claudeAdapter.parseLocalCommandEnds!(commands)).toEqual([
      { command: '/context', at: '2026-11-09T09:05:52.418Z' },
      { command: '/model', at: '2026-11-09T09:06:09.410Z' },
      { command: '/config', at: '2026-11-09T09:06:37.014Z' },
    ]);
  });

  it('ends /compact when its output is written, after the compaction, not when it was typed', async () => {
    expect(await claudeAdapter.parseLocalCommandEnds!(compact)).toEqual([
      { command: '/compact', at: '2026-11-09T08:37:31.184Z' },
    ]);
  });

  it('gives no end while a command has not written its output yet', async () => {
    const lines = (await readFile(compact, 'utf8')).trim().split('\n');
    const file = path.join(dir, 'compacting.jsonl');
    await writeFile(file, lines.filter((line) => !line.includes('<local-command-stdout>')).join('\n') + '\n');
    expect(await claudeAdapter.parseLocalCommandEnds!(file)).toEqual([]);
  });
});
