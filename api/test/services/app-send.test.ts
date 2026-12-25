import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeAdapter } from '../../src/providers/claude.js';
import { __resetTranscriptCacheForTests } from '../../src/providers/jsonl.js';
import { compareDelivered, deliveredIn } from '../../src/services/app-send.js';

describe('compareDelivered', () => {
  const sent = '額度快用完了，接下來會交給另一個 LLM 接手。請把交接內容用 Markdown 寫到 /p/.hestia/handoffs/20261005-024513Z-dc6ee9c1.md：任務目標。';
  it.each([
    ['whole', sent, 'exact'],
    ['whole, rewrapped', sent.replace('。請', '。\n請'), 'exact'],
    ['its head lost (the Codex 0.160.0 incident)', sent.slice(sent.indexOf('0261005')), 'partial'],
    ['its tail lost', sent.slice(0, 30), 'partial'],
    ['something else', '繼續', 'missing'],
  ] as const)('%s', (_name, received, expected) => {
    expect(compareDelivered(received, sent)).toBe(expected);
  });
});

// 工單「同一個通知會送兩次」(2026-12-16): a session's message passed on by Hestia (session-mention) typed in while
// Claude Code 2.1.346 was running a tool, taken into that turn — recorded only as a queued_command attachment, never a
// user message (fixtures/queued-sends, the real records' structure, contents replaced). Read back as not arrived, it was
// typed again a minute later.
describe('deliveredIn: what was typed, read back from the transcript', () => {
  const FIXTURE = path.join(import.meta.dirname, '../fixtures/queued-sends/claude.hestia-notice-absorbed-mid-turn.2.1.346.jsonl');
  const SENT_AT = '2026-12-15T18:18:27.474Z';
  let dir: string;
  let notice: string;
  let lines: string[];
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'delivered-in-'));
    lines = (await readFile(FIXTURE, 'utf-8')).trim().split('\n');
    const attachment = lines.map((line) => JSON.parse(line) as { attachment?: { type: string; prompt?: string } }).find((rec) => rec.attachment?.type === 'queued_command');
    notice = attachment!.attachment!.prompt!;
  });
  afterEach(async () => {
    __resetTranscriptCacheForTests();
    await rm(dir, { recursive: true, force: true });
  });
  const upTo = async (count: number) => {
    const file = path.join(dir, `t${count}.jsonl`);
    await writeFile(file, `${lines.slice(0, count).join('\n')}\n`);
    return file;
  };

  it('taken into the turn going on: arrived, the turn over or not', async () => {
    const absorbed = lines.findIndex((line) => line.includes('"queued_command"'));
    expect(await deliveredIn(claudeAdapter, await upTo(absorbed + 1), notice, SENT_AT)).toBe('exact');
    expect(await deliveredIn(claudeAdapter, await upTo(lines.length), notice, SENT_AT)).toBe('exact');
  });

  it('still in the CLI\'s queue, not written yet: missing', async () => {
    const enqueued = lines.findIndex((line) => line.includes('"enqueue"'));
    expect(await deliveredIn(claudeAdapter, await upTo(enqueued + 1), notice, SENT_AT)).toBe('missing');
  });

  it('a message of the user\'s after it does not hide it', async () => {
    const later = JSON.stringify({ type: 'user', timestamp: '2026-12-15T18:19:00.000Z', isSidechain: false, promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: '繼續' } });
    lines.push(later);
    expect(await deliveredIn(claudeAdapter, await upTo(lines.length), notice, SENT_AT)).toBe('exact');
  });
});
