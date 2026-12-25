import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cancelledTextInBox } from '../../src/providers/claude-input-box.js';
import { claudeMessagesFromRecords } from '../../src/providers/claude.js';
import { classifyBox, cancelledSendCandidate, ownSends } from '../../src/sync/cancelledSend.js';
import { markCancelled, recordSend } from '../../src/sync/delivery.js';

const T0 = Date.parse('2026-10-30T08:31:33.700Z');
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

// The real 2.1.314 transcript: two sends cancelled by an early Esc (only
// their user records), a finished turn, another cancelled send, and a reply
// stopped once it was being written (fixtures/cancelled-send).
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/cancelled-send/claude.early-and-late-esc.2.1.314.jsonl');
const RECORDS = readFileSync(FIXTURE, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as unknown);
const upTo = (iso: string) => RECORDS.filter((record) => (record as { timestamp?: string }).timestamp! <= iso);
const messagesUpTo = (iso: string) => claudeMessagesFromRecords(upTo(iso), false);

describe('ownSends', () => {
  it('lists the cancelled sends still kept and the latest send', () => {
    const conversation = {
      unconfirmedSends: markCancelled(recordSend(undefined, 'older', at(0)), 'older', at(0)),
      lastUserMessageText: 'latest', lastUserMessageAt: at(5_000),
    };
    expect(ownSends(conversation)).toEqual([
      { text: 'older', at: at(0), cancelled: true },
      { text: 'latest', at: at(5_000), cancelled: false },
    ]);
  });

  it('leaves out a latest message typed in the terminal', () => {
    expect(ownSends({ lastUserMessageText: 'typed there', lastUserMessageAt: at(0), terminalMessageAts: [at(0)] })).toEqual([]);
  });
});

describe('classifyBox', () => {
  const own = [{ text: '給我一段200字中文', at: at(0), cancelled: false }];
  it('tells an empty box, a box holding the app\'s own send, and one holding anything else apart', () => {
    expect(classifyBox('', own, cancelledTextInBox)).toEqual({ kind: 'empty' });
    expect(classifyBox(null, own, cancelledTextInBox)).toEqual({ kind: 'unread' });
    expect(classifyBox('給我一段200字中文', own, cancelledTextInBox)).toEqual({ kind: 'own', send: own[0] });
    expect(classifyBox('我在終端機打的字', own, cancelledTextInBox)).toEqual({ kind: 'other' });
  });

  it('never takes the send with more typed after it for the send alone', () => {
    expect(classifyBox('給我一段200字中文給我一段200字中文', own, cancelledTextInBox)).toEqual({ kind: 'other' });
  });
});

describe('cancelledSendCandidate', () => {
  const conversation = (text: string, sentAt: string) => ({ lastUserMessageText: text, lastUserMessageAt: sentAt });

  it('is the latest send when the transcript has only its user record, no reply', () => {
    // 08:31:33.797: the user record, then nothing but the API request.
    const messages = messagesUpTo('2026-10-30T08:33:00Z');
    expect(cancelledSendCandidate(conversation('給我一段200字中文', '2026-10-30T08:31:33.700Z'), messages, Date.parse('2026-10-30T08:33:00Z')))
      .toEqual({ text: '給我一段200字中文', at: '2026-10-30T08:31:33.700Z', offer: true });
  });

  it('is nothing once a reply to it was written (a stop once it had started)', () => {
    const messages = messagesUpTo('2026-10-30T08:35:23Z');
    expect(cancelledSendCandidate(conversation('寫一篇3000字的中文長文，主題是城市的歷史，分十段', '2026-10-30T08:35:13.300Z'), messages, Date.parse('2026-10-30T08:35:30Z'))).toBeNull();
  });

  it('waits a moment after the send: the box still shows text just typed', () => {
    const messages = messagesUpTo('2026-10-30T08:33:00Z');
    expect(cancelledSendCandidate(conversation('給我一段200字中文', '2026-10-30T08:31:33.700Z'), messages, Date.parse('2026-10-30T08:31:34.000Z'))).toBeNull();
  });

  it('is not offered back when it was typed in the terminal', () => {
    const messages = messagesUpTo('2026-10-30T08:33:00Z');
    expect(cancelledSendCandidate({ ...conversation('給我一段200字中文', '2026-10-30T08:31:33.797Z'), terminalMessageAts: ['2026-10-30T08:31:33.797Z'] }, messages, Date.parse('2026-10-30T08:33:00Z')))
      .toEqual({ text: '給我一段200字中文', at: '2026-10-30T08:31:33.797Z', offer: false });
  });

  it('is nothing with no send, or a send already cancelled', () => {
    expect(cancelledSendCandidate({ lastUserMessageText: null, lastUserMessageAt: null }, [], T0)).toBeNull();
    const sentAt = '2026-10-30T08:31:33.700Z';
    expect(cancelledSendCandidate({ ...conversation('給我一段200字中文', sentAt), unconfirmedSends: markCancelled([], '給我一段200字中文', sentAt) }, messagesUpTo('2026-10-30T08:33:00Z'), Date.parse('2026-10-30T08:33:00Z'))).toBeNull();
  });
});
