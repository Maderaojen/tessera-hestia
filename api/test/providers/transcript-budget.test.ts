import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeAdapter } from '../../src/providers/claude.js';
import { __resetTranscriptCacheForTests, readJsonlDerived, transcriptReadStats } from '../../src/providers/jsonl.js';

// What a poll tick asks of every session's transcript (polling/index.ts: the
// permission mode, background subagents, a turn left open), held to a
// budget (ADR 0048). On 2026-10-27 the dev backend kept a core busy: the
// record cache held 8 files, it polled 13 sessions, and each tick parsed
// 50–80 MB transcripts again from the start.

let dir: string;
const SESSIONS = 20;

const line = (record: unknown) => `${JSON.stringify(record)}\n`;
// A Claude transcript of about 120 KB: a permission-mode record, then turns.
function transcript(index: number): string {
  let text = line({ type: 'permission-mode', permissionMode: 'default', sessionId: `s${index}` });
  for (let turn = 0; turn < 120; turn += 1) {
    text += line({ type: 'user', uuid: `u${index}-${turn}`, timestamp: '2026-10-27T01:00:00.000Z', message: { role: 'user', content: `ask ${turn} ${'x'.repeat(400)}` } });
    text += line({ type: 'assistant', uuid: `a${index}-${turn}`, timestamp: '2026-10-27T01:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: `answer ${turn} ${'y'.repeat(500)}` }], stop_reason: 'end_turn' } });
  }
  return text;
}

async function tick(files: readonly string[]): Promise<void> {
  for (const file of files) {
    await claudeAdapter.readPermissionModes!(file);
    await claudeAdapter.openTurnAtEnd!(file);
    await claudeAdapter.openBackgroundSubagents!(file);
  }
}

let files: string[];
beforeEach(async () => {
  __resetTranscriptCacheForTests();
  dir = await mkdtemp(path.join(os.tmpdir(), 'transcript-budget-'));
  files = [];
  for (let index = 0; index < SESSIONS; index += 1) {
    const file = path.join(dir, `s${index}.jsonl`);
    await writeFile(file, transcript(index));
    files.push(file);
  }
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('a poll tick\'s reads of the transcripts', () => {
  it('parses each transcript once, then nothing while none of them changes', async () => {
    await tick(files);
    const first = transcriptReadStats();
    const total = files.length * transcript(0).length;
    expect(first.bytesParsed).toBeGreaterThanOrEqual(total * 0.95);
    expect(first.bytesParsed).toBeLessThanOrEqual(total * 1.05);
    for (let again = 0; again < 5; again += 1) await tick(files);
    const later = transcriptReadStats();
    expect(later.bytesParsed).toBe(first.bytesParsed);
    expect(later.reads).toBe(first.reads);
  });

  it('a transcript written to is read for its new lines only, the others not at all', async () => {
    await tick(files);
    const before = transcriptReadStats();
    const added = line({ type: 'permission-mode', permissionMode: 'plan', sessionId: 's3' });
    await appendFile(files[3]!, added);
    await tick(files);
    const after = transcriptReadStats();
    // Parsed once; each of the three questions opens the file to see it grew.
    expect(after.bytesParsed - before.bytesParsed).toBe(added.length);
    expect(after.reads - before.reads).toBe(3);
    expect((await claudeAdapter.readPermissionModes!(files[3]!)).last).toEqual({ mode: 'other', cli: 'plan' });
  });

  it('answers each question again once the file changes, and keeps the answers apart', async () => {
    const file = files[0]!;
    let asked = 0;
    const count = (records: readonly unknown[]) => { asked += 1; return records.length; };
    expect(await readJsonlDerived(file, 'count', count)).toBe(241);
    expect(await readJsonlDerived(file, 'count', count)).toBe(241);
    expect(await readJsonlDerived(file, 'other', () => 'x')).toBe('x');
    expect(asked).toBe(1);
    await appendFile(file, line({ type: 'user', message: { role: 'user', content: 'more' } }));
    expect(await readJsonlDerived(file, 'count', count)).toBe(242);
    expect(asked).toBe(2);
  });

  it('a file that goes away answers from no records', async () => {
    await rm(files[0]!);
    expect(await readJsonlDerived(files[0]!, 'count', (records) => records.length)).toBe(0);
  });
});
