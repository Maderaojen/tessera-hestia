import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claudeMessagesFromRecords } from '../../src/providers/claude.js';
import { assembleCompleteTurns } from '../../src/providers/msg.js';

// The real 2.1.314 transcript (fixtures/cancelled-send): three sends taken
// back by an early Esc, each followed by a prompt with the same parentUuid
// and no reply in between, a finished turn, another taken back, and a
// reply stopped once it was being written.
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/cancelled-send/claude.early-and-late-esc.2.1.314.jsonl');
const RECORDS = readFileSync(FIXTURE, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as unknown);
const messagesUpTo = (iso: string) => claudeMessagesFromRecords(RECORDS.filter((record) => (record as { timestamp?: string }).timestamp! <= iso), false);

describe('the messages of a transcript with cancelled sends', () => {
  it('leaves out a user record the next message branched from before (no reply in between)', () => {
    expect(claudeMessagesFromRecords(RECORDS, false).filter((message) => message.role === 'user').map((message) => [message.text.slice(0, 12), message.ts]))
      .toEqual([
        ['寫一段300字的中文短文', '2026-10-30T08:34:40.562Z'],
        ['寫一篇3000字的中文長', '2026-10-30T08:35:13.401Z'],
      ]);
  });

  it('keeps the latest one while nothing has branched from before it yet', () => {
    expect(messagesUpTo('2026-10-30T08:33:00Z').map((message) => message.text)).toEqual(['給我一段200字中文']);
  });
});

describe('the turns of a transcript with cancelled sends', () => {
  it('has no turn for a prompt the CLI took back', () => {
    const turns = assembleCompleteTurns(claudeMessagesFromRecords(RECORDS, true));
    expect(turns.map((turn) => [turn.user.text.slice(0, 12), turn.assistant.interrupted ?? false])).toEqual([
      ['寫一段300字的中文短文', false],
      ['寫一篇3000字的中文長', true],
    ]);
  });
});
