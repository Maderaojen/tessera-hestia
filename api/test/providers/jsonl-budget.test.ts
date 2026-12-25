import { appendFile, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The transcript cache held to its byte budget (config.ts), here a small
// one so a few lines go past it.
vi.mock('../../src/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/config.js')>()),
  TRANSCRIPT_CACHE_MAX_BYTES: 10_000,
  TRANSCRIPT_CACHE_COLD_MAX_BYTES: 3_000,
}));

const { __resetTranscriptCacheForTests, readJsonlLines, transcriptReadStats } = await import('../../src/providers/jsonl.js');
const { TRANSCRIPT_CACHE_COLD_IDLE_MS, TRANSCRIPT_CACHE_IDLE_MS } = await import('../../src/config.js');

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'jsonl-budget-'));
  __resetTranscriptCacheForTests();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

// `count` lines of about 100 bytes each.
const lines = (tag: string, count: number) => Array.from({ length: count }, (_, i) => `${JSON.stringify({ tag, i, text: 'x'.repeat(80) })}\n`).join('');
// What the cache counts of them: each line's bytes, its line break left out.
const bytes = (text: string) => Buffer.byteLength(text) - text.split('\n').length + 1;

describe('the transcript cache budget', () => {
  it('counts what a file grew by, so the kept bytes match the lines kept', async () => {
    const file = path.join(dir, 'a.jsonl');
    const first = lines('a', 20);
    const more = lines('a2', 20);
    await writeFile(file, first);
    await readJsonlLines(file);
    await appendFile(file, more);
    expect(await readJsonlLines(file)).toHaveLength(40);
    expect(transcriptReadStats().cachedBytes).toBe(bytes(first) + bytes(more));
  });

  it('lets the least recently read file go once growth takes the cache past its budget, and never counts below zero', async () => {
    const a = path.join(dir, 'a.jsonl');
    const b = path.join(dir, 'b.jsonl');
    const aFirst = lines('a', 40);
    const aMore = lines('a2', 40);
    const bAll = lines('b', 40);
    await writeFile(a, aFirst);
    await readJsonlLines(a);
    await appendFile(a, aMore);
    await readJsonlLines(a);
    await writeFile(b, bAll);
    await readJsonlLines(b);
    // a (about 8 KB) and b (about 4 KB) together are past 10 KB: a, read first, goes.
    expect(transcriptReadStats()).toMatchObject({ cachedFiles: 1, cachedBytes: bytes(bAll) });
    // Read again, a is parsed whole and b goes in turn.
    expect(await readJsonlLines(a)).toHaveLength(80);
    expect(transcriptReadStats()).toMatchObject({ cachedFiles: 1, cachedBytes: bytes(aFirst) + bytes(aMore) });
  });

  it('a file rewritten rather than appended to is counted once, at its new size', async () => {
    const file = path.join(dir, 'a.jsonl');
    await writeFile(file, lines('a', 30));
    await readJsonlLines(file);
    const rewritten = lines('z', 5);
    await writeFile(file, rewritten);
    expect(await readJsonlLines(file)).toHaveLength(5);
    expect(transcriptReadStats().cachedBytes).toBe(bytes(rewritten));
  });

  it('lets a transcript nobody was writing to go a short while after its last read, and keeps one being written to', async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    const done = await coldFile('done', 5, start);
    const live = path.join(dir, 'live.jsonl');
    await writeFile(live, lines('l', 5));
    await readJsonlLines(done);
    await readJsonlLines(live);
    expect(transcriptReadStats().cachedFiles).toBe(2);

    now.mockReturnValue(start + TRANSCRIPT_CACHE_COLD_IDLE_MS);
    await readJsonlLines(live);
    expect(transcriptReadStats()).toMatchObject({ cachedFiles: 1, cachedBytes: bytes(lines('l', 5)) });
    // The one still kept is answered without parsing it again.
    const parsed = transcriptReadStats().bytesParsed;
    expect(await readJsonlLines(live)).toHaveLength(5);
    expect(transcriptReadStats().bytesParsed).toBe(parsed);
  });

  it('holds transcripts nobody was writing to within their own smaller budget, least recently read first', async () => {
    const start = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(start);
    const live = path.join(dir, 'live.jsonl');
    await writeFile(live, lines('l', 40));
    await readJsonlLines(live);
    // Three of about 2 KB each, past the 3 KB kept of such files: only the last read stays, with the one being written to.
    for (const tag of ['x', 'y', 'z']) await readJsonlLines(await coldFile(tag, 20, start));
    expect(transcriptReadStats()).toMatchObject({ cachedFiles: 2, cachedBytes: bytes(lines('l', 40)) + bytes(lines('z', 20)) });
  });
});

// A transcript last written to before the cache's idle time.
async function coldFile(tag: string, count: number, now: number): Promise<string> {
  const file = path.join(dir, `${tag}.jsonl`);
  await writeFile(file, lines(tag, count));
  const longAgo = new Date(now - TRANSCRIPT_CACHE_IDLE_MS - 60_000);
  await utimes(file, longAgo, longAgo);
  return file;
}
