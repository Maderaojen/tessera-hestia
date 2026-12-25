import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetTranscriptCacheForTests, omittedDataOf, readJsonlLines, readOmittedData, transcriptReadStats } from '../../src/providers/jsonl.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'jsonl-test-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('readJsonlLines', () => {
  it('parses each non-empty line as JSON', async () => {
    const file = path.join(dir, 'x.jsonl');
    await writeFile(file, '{"a":1}\n{"a":2}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('skips blank lines', async () => {
    const file = path.join(dir, 'x.jsonl');
    await writeFile(file, '{"a":1}\n\n\n{"a":2}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('skips a malformed line instead of throwing', async () => {
    const file = path.join(dir, 'x.jsonl');
    await writeFile(file, '{"a":1}\nnot json at all\n{"a":2}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('tolerates a truncated trailing line from a mid-write poll', async () => {
    const file = path.join(dir, 'x.jsonl');
    await writeFile(file, '{"a":1}\n{"a":2,"b":"unterm', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }]);
  });

  it('returns an empty array when the file does not exist', async () => {
    expect(await readJsonlLines(path.join(dir, 'missing.jsonl'))).toEqual([]);
  });
});

describe('readJsonlLines across reads of a growing file', () => {
  it('picks up appended lines, including a trailing line finished later', async () => {
    const file = path.join(dir, 'grow.jsonl');
    await writeFile(file, '{"a":1}\n{"a":2,"b":"unterm', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }]);
    await appendFile(file, 'inated"}\n{"a":3}', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2, b: 'unterminated' }, { a: 3 }]);
    await appendFile(file, '\n{"a":4}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2, b: 'unterminated' }, { a: 3 }, { a: 4 }]);
  });

  it('starts over when the file is rewritten rather than appended to', async () => {
    const file = path.join(dir, 'rewrite.jsonl');
    await writeFile(file, '{"a":1}\n{"a":2}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2 }]);
    await writeFile(file, '{"z":1}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ z: 1 }]);
    await writeFile(file, '{"y":1}\n{"y":2}\n{"y":3}\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ y: 1 }, { y: 2 }, { y: 3 }]);
  });

  it('does not duplicate records when reads of one file overlap', async () => {
    const file = path.join(dir, 'concurrent.jsonl');
    await writeFile(file, '{"a":1}\n', 'utf-8');
    await readJsonlLines(file);
    await appendFile(file, '{"a":2}\n', 'utf-8');
    const [first, second] = await Promise.all([readJsonlLines(file), readJsonlLines(file)]);
    expect(first).toEqual([{ a: 1 }, { a: 2 }]);
    expect(second).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('lets go of a file not read for a while, and keeps the ones being read', async () => {
    __resetTranscriptCacheForTests();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const idle = path.join(dir, 'idle.jsonl');
      const busy = path.join(dir, 'busy.jsonl');
      await writeFile(idle, '{"a":1}\n', 'utf-8');
      await writeFile(busy, '{"b":1}\n', 'utf-8');
      await readJsonlLines(idle);
      await readJsonlLines(busy);
      expect(transcriptReadStats().cachedFiles).toBe(2);
      vi.advanceTimersByTime(6 * 60_000);
      await appendFile(busy, '{"b":2}\n', 'utf-8');
      expect(await readJsonlLines(busy)).toEqual([{ b: 1 }, { b: 2 }]);
      expect(transcriptReadStats().cachedFiles).toBe(1);
      // Read again, it is parsed again, whole.
      const before = transcriptReadStats().bytesParsed;
      expect(await readJsonlLines(idle)).toEqual([{ a: 1 }]);
      expect(transcriptReadStats().bytesParsed - before).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns empty once the file is gone', async () => {
    const file = path.join(dir, 'gone.jsonl');
    await writeFile(file, '{"a":1}\n', 'utf-8');
    await readJsonlLines(file);
    await rm(file);
    expect(await readJsonlLines(file)).toEqual([]);
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- reaching into nested transcript records
type Rec = Record<string, any>;

describe('images left out of the cached transcript', () => {
  const screenshot = (fill: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: fill.repeat(20_000) } });
  const toolResult = (fill: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'ok' }, screenshot(fill), screenshot(fill.toLowerCase())] }] } });

  it('keeps where a large base64 block is, not its data, and reads it back from the file', async () => {
    __resetTranscriptCacheForTests();
    const file = path.join(dir, 'x.jsonl');
    const small = { type: 'image', source: { type: 'base64', data: 'iVBORw0K' } };
    await writeFile(file, `${JSON.stringify({ a: 1 })}\n${JSON.stringify(toolResult('A'))}\n${JSON.stringify({ small })}\n`, 'utf-8');
    const records = await readJsonlLines(file) as Rec[];
    const blocks = records[1]!.message.content[0].content;
    expect(blocks[1].source.data).toBe('');
    expect(records[2]).toEqual({ small });
    expect(await readOmittedData(omittedDataOf(blocks[1].source)!)).toBe('A'.repeat(20_000));
    expect(await readOmittedData(omittedDataOf(blocks[2].source)!)).toBe('a'.repeat(20_000));
    // What the cache holds leaves the images out.
    expect(transcriptReadStats().cachedBytes).toBeLessThan(1_000);
  });

  it('places blocks right in lines appended later and in lines longer than one read', async () => {
    __resetTranscriptCacheForTests();
    const file = path.join(dir, 'x.jsonl');
    await writeFile(file, `${JSON.stringify({ a: 1 })}\n`, 'utf-8');
    await readJsonlLines(file);
    const huge = { type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', data: 'B'.repeat(5 * 1024 * 1024) } }] }] } };
    await appendFile(file, `${JSON.stringify(toolResult('C'))}\n${JSON.stringify(huge)}\n`, 'utf-8');
    const records = await readJsonlLines(file) as Rec[];
    expect(records).toHaveLength(3);
    expect(await readOmittedData(omittedDataOf(records[1]!.message.content[0].content[1].source)!)).toBe('C'.repeat(20_000));
    expect((await readOmittedData(omittedDataOf(records[2]!.message.content[0].content[0].source)!))?.length).toBe(5 * 1024 * 1024);
  });

  // Claude Code's copy of a file a tool read (toolUseResult.file.base64): the
  // image the message's own content holds again, and nothing reads it.
  it('leaves out the copy of a read image in a tool result, keeping the rest of it', async () => {
    __resetTranscriptCacheForTests();
    const file = path.join(dir, 'x.jsonl');
    const read = { ...toolResult('D'), toolUseResult: { type: 'image', file: { base64: 'D'.repeat(80_000), type: 'image/png', originalSize: 123 } } };
    await writeFile(file, `${JSON.stringify(read)}
`, 'utf-8');
    const [record] = await readJsonlLines(file) as Rec[];
    expect(record!.toolUseResult).toEqual({ type: 'image' });
    expect(transcriptReadStats().cachedBytes).toBeLessThan(1_000);
  });
});

// Records the CLI keeps for itself that nothing here reads — a copy of each
// API request (Claude Code's api-request-blob, tens of MB in a long
// session) — are not kept at all.
describe('records nothing reads', () => {
  it('skips an api-request-blob and keeps the records around it', async () => {
    __resetTranscriptCacheForTests();
    const file = path.join(dir, 'x.jsonl');
    const blob = { type: 'api-request-blob', sessionId: 's', hash: 'h', message: { content: [{ type: 'text', text: 'x'.repeat(50_000) }] } };
    await writeFile(file, `${JSON.stringify({ a: 1 })}\n${JSON.stringify(blob)}\n${JSON.stringify({ a: 2 })}\n`, 'utf-8');
    expect(await readJsonlLines(file)).toEqual([{ a: 1 }, { a: 2 }]);
    expect(transcriptReadStats().cachedBytes).toBeLessThan(1_000);
  });

  it("keeps a hook's attachment as just its type, and a queued message's whole", async () => {
    __resetTranscriptCacheForTests();
    const file = path.join(dir, 'x.jsonl');
    const hook = { type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:startup', command: 'c'.repeat(5_000), exitCode: 0 } };
    const queued = { type: 'attachment', attachment: { type: 'queued_command', prompt: 'next', command: 'kept' } };
    await writeFile(file, `${JSON.stringify(hook)}\n${JSON.stringify(queued)}\n`, 'utf-8');
    expect(await readJsonlLines(file)).toEqual([
      { type: 'attachment', attachment: { type: 'hook_success' } },
      queued,
    ]);
    expect(transcriptReadStats().cachedBytes).toBeLessThan(1_000);
  });

  // 2026-11-11: what six live sessions kept was a third these (usage,
  // wireToolInputs, the CLI's copies of tool output, file snapshots).
  it('keeps the fields that are read and leaves out the ones nothing reads', async () => {
    __resetTranscriptCacheForTests();
    const file = path.join(dir, 'x.jsonl');
    const assistant = {
      type: 'assistant', uuid: 'u1', parentUuid: 'u0', sessionId: 's', version: '2.1.330', gitBranch: 'main', cwd: '/w', isSidechain: false, timestamp: 't',
      requestId: 'r', userType: 'external', entrypoint: 'cli', wireToolInputs: { x: 'w'.repeat(3_000) },
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' } }], stop_reason: 'tool_use', usage: { input_tokens: 1, server_tool_use: 'u'.repeat(3_000) } },
    };
    const result = {
      type: 'user', uuid: 'u2', cwd: '/w', promptId: 'p', serverClassifierContext: 'c'.repeat(3_000),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'out' }] },
      toolUseResult: { stdout: 'o'.repeat(3_000), stderr: '', bashEditDiff: 'd', originalFile: 'f', structuredPatch: [{ lines: ['+x'] }], agentId: 'ag', isAsync: false, status: 'completed', description: 'job' },
    };
    const snapshot = { type: 'file-history-snapshot', messageId: 'm', snapshot: { trackedFileBackups: { a: 'b'.repeat(3_000) } } };
    const system = { type: 'system', subtype: 'turn_duration', uuid: 'u3', hookInfos: [{ command: 'h'.repeat(3_000) }] };
    await writeFile(file, [assistant, result, snapshot, system].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    expect(await readJsonlLines(file)).toEqual([
      { type: 'assistant', uuid: 'u1', version: '2.1.330', cwd: '/w', isSidechain: false, timestamp: 't', message: { role: 'assistant', content: assistant.message.content, stop_reason: 'tool_use' } },
      { type: 'user', uuid: 'u2', cwd: '/w', promptId: 'p', message: result.message, toolUseResult: { structuredPatch: [{ lines: ['+x'] }], agentId: 'ag', isAsync: false, status: 'completed', description: 'job' } },
      { type: 'file-history-snapshot', messageId: 'm' },
      { type: 'system', subtype: 'turn_duration', uuid: 'u3' },
    ]);
    expect(transcriptReadStats().cachedBytes).toBeLessThan(2_000);
  });
});
