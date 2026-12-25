import { open, stat } from 'node:fs/promises';
import { TRANSCRIPT_CACHE_COLD_IDLE_MS, TRANSCRIPT_CACHE_COLD_MAX_BYTES, TRANSCRIPT_CACHE_IDLE_MS, TRANSCRIPT_CACHE_MAX_BYTES, TRANSCRIPT_DERIVED_MAX_FILES } from '../config.js';

// Transcripts are append-only and re-read every poll, several times per
// tick, and a long one runs to tens of MB — a full read + parse each time
// held the event loop for ~100ms per call. So each file's parsed records
// are cached, and a later read parses only the bytes appended since.
// Anything that doesn't look like a pure append (different inode, shorter
// file, changed head, no line break where the last read stopped) starts
// over from scratch.
//
// Images are not kept: a Claude transcript holds every screenshot a tool
// looked at as base64 (one of 327 MB was 255 MB of them, 2026-11-02), and
// keeping them parsed took the backend past 2 GB and into a restart every
// 20 minutes. A large base64 block's data is replaced by where it is
// (OmittedData) and read back from the file when an image is asked for
// (readOmittedData). The file is read in pieces, never whole. A copy of an
// image a tool read, and the records nothing reads, are not kept at all
// (slim, UNREAD_RECORD_TYPES): without them the transcripts being written
// to fit the cache instead of pushing each other out and being parsed
// whole again.
type Entry = {
  dev: number;
  ino: number;
  head: Buffer;
  // Bytes consumed so far: always just past a '\n', so every record in
  // `records` came from a complete line.
  offset: number;
  records: unknown[];
  // About how much the records hold (the lines' bytes, less what was left out).
  kept: number;
  // What of `kept` is in cachedBytes: `kept` as it was when last kept. A read
  // that appends grows `kept` on the cached entry itself before keeping it
  // again, so taking `kept` back out then took out what was never put in,
  // and the count fell behind by every byte appended (below zero on dev,
  // 2026-12-10, Q-T1054), letting the cache hold far past its budget.
  counted: number;
  // When they were last read (Date.now()).
  readAt: number;
  // Nobody was writing to the file when it was last read: kept for less
  // (TRANSCRIPT_CACHE_COLD_IDLE_MS, TRANSCRIPT_CACHE_COLD_MAX_BYTES).
  cold: boolean;
};

const HEAD_BYTES = 64;
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
// A base64 block longer than this keeps its place, not its data.
const OMIT_DATA_OVER = 4 * 1024;
const cache = new Map<string, Entry>();
let cachedBytes = 0;

/** Where a left-out base64 block is: its line in the file, and which block of that line. */
export type OmittedData = { file: string; offset: number; length: number; index: number };

// What reading transcripts has cost so far, for the host's own measurements
// (ADR 0048) and the tests that hold it to its budget.
export type TranscriptReadStats = { reads: number; bytesParsed: number; derivedHits: number; derivedMisses: number; cachedFiles: number; cachedBytes: number };
const counters = { reads: 0, bytesParsed: 0, derivedHits: 0, derivedMisses: 0 };
export function transcriptReadStats(): TranscriptReadStats {
  return { ...counters, cachedFiles: cache.size, cachedBytes };
}
/** Tests only: forget every cached file, remembered answer and count. */
export function __resetTranscriptCacheForTests(): void {
  cache.clear();
  if (sweep) clearTimeout(sweep);
  sweep = null;
  derived.clear();
  cachedBytes = 0;
  Object.assign(counters, { reads: 0, bytesParsed: 0, derivedHits: 0, derivedMisses: 0 });
}

function forget(filePath: string): void {
  const entry = cache.get(filePath);
  if (entry) cachedBytes -= entry.counted;
  cache.delete(filePath);
}

// Files not read for their idle time go (TRANSCRIPT_CACHE_IDLE_MS, or
// TRANSCRIPT_CACHE_COLD_IDLE_MS for one nobody was writing to); then the
// least recently read ones nobody was writing to, until those fit
// TRANSCRIPT_CACHE_COLD_MAX_BYTES; then the least recently read ones,
// until the rest fit the budget. The file just read stays even when it
// alone is over it (dropping it would only make the next read parse it all
// again).
function keep(filePath: string, entry: Entry, writtenAt: number): void {
  forget(filePath);
  entry.readAt = Date.now();
  entry.cold = entry.readAt - writtenAt > TRANSCRIPT_CACHE_IDLE_MS;
  cache.set(filePath, entry);
  entry.counted = entry.kept;
  cachedBytes += entry.counted;
  letIdleGo(entry.readAt);
  let coldBytes = 0;
  for (const held of cache.values()) if (held.cold) coldBytes += held.counted;
  for (const [oldest, held] of cache) {
    if (oldest === filePath || coldBytes <= TRANSCRIPT_CACHE_COLD_MAX_BYTES) break;
    if (!held.cold) continue;
    coldBytes -= held.counted;
    forget(oldest);
  }
  for (const [oldest] of cache) {
    if (oldest === filePath || cachedBytes <= TRANSCRIPT_CACHE_MAX_BYTES) break;
    forget(oldest);
  }
  sweepLater();
}

function letIdleGo(now: number): void {
  for (const [filePath, held] of cache) {
    if (now - held.readAt >= (held.cold ? TRANSCRIPT_CACHE_COLD_IDLE_MS : TRANSCRIPT_CACHE_IDLE_MS)) forget(filePath);
  }
}

// What a quiet host read goes too, without a later read to let it go.
let sweep: ReturnType<typeof setTimeout> | null = null;
function sweepLater(): void {
  if (sweep) return;
  sweep = setTimeout(() => {
    sweep = null;
    letIdleGo(Date.now());
    if (cache.size > 0) sweepLater();
  }, TRANSCRIPT_CACHE_COLD_IDLE_MS);
  sweep.unref();
}
// Concurrent reads of one file (e.g. parseMessages + parseFollowUps under
// Promise.all) must not both append the same new bytes to one entry.
const inflight = new Map<string, Promise<readonly unknown[]>>();

// Every base64 block of a record, in the same order each time (keys and
// items as parsed): `visit` gets each, with its number.
function eachBase64(value: unknown, visit: (block: Record<string, unknown>, index: number) => void, counter = { n: 0 }): void {
  if (Array.isArray(value)) {
    for (const item of value) eachBase64(item, visit, counter);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const object = value as Record<string, unknown>;
  if (object.type === 'base64' && typeof object.data === 'string') visit(object, counter.n++);
  for (const key in object) {
    const child = object[key];
    if (child && typeof child === 'object') eachBase64(child, visit, counter);
  }
}

/** A record with its large base64 blocks left out; returns how many characters were. */
function slim(record: unknown, where: Omit<OmittedData, 'index'>): number {
  let omitted = 0;
  eachBase64(record, (block, index) => {
    const data = block.data as string;
    if (data.length <= OMIT_DATA_OVER) return;
    omitted += data.length;
    block.data = '';
    block.omittedData = { ...where, index } satisfies OmittedData;
  });
  // Claude Code's copy of an image a tool read (toolUseResult.file.base64):
  // the message's content holds the same image as a block (above), and
  // nothing reads this one, so it is dropped rather than placed (one
  // session's were 115 MB of its 359, 2026-11-05).
  const file = (record as { toolUseResult?: { file?: { base64?: unknown } } } | null)?.toolUseResult?.file;
  if (file && typeof file.base64 === 'string' && file.base64.length > OMIT_DATA_OVER) {
    omitted += file.base64.length;
    file.base64 = '';
  }
  return omitted;
}

// Fields of Claude Code's records that nothing here reads, left out of the
// cached copy (2026-11-11: about half of what six live sessions kept,
// 190 MB). What is read, and so kept: a record's type, subtype, uuid,
// timestamp, version (module-host/sessions.ts), cwd, isSidechain, promptId,
// promptSource, origin and the rest, its message's role/content/stop_reason,
// toolUseResult's structuredPatch (process/claude.ts) and
// agentId/isAsync/status/description (claude-subagents.ts), and a
// queued_command attachment whole (providers/claude.ts). A reader that needs
// one of the fields below has to take it off these lists.
const UNREAD_FIELDS = new Set(['wireToolInputs', 'serverClassifierContext', 'parentUuid', 'logicalParentUuid', 'userType', 'slug', 'sessionId', 'gitBranch', 'entrypoint', 'requestId']);
const UNREAD_MESSAGE_FIELDS = new Set(['usage', 'stop_details', 'context_management']);
// The CLI's copies of what a tool printed or read: the message's
// tool_result holds what is shown.
const UNREAD_TOOL_RESULT_FIELDS = new Set(['stdout', 'stderr', 'bashEditDiff', 'originalFile', 'file', 'content']);
// What is read of an attachment other than a queued message: its type and
// prompt (claude-subagents.ts, providers/claude.ts). A hook's whole command
// each time, the prompt snapshot's tool list and the like are not.
const READ_ATTACHMENT_FIELDS = new Set(['type', 'prompt', 'timestamp']);

function sizeOf(value: unknown): number {
  if (value === undefined) return 0;
  return typeof value === 'string' ? value.length : JSON.stringify(value)?.length ?? 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// A new object rather than `delete`: an object V8 has deleted keys from
// turns into a dictionary and holds more than the fields it lost.
function without(object: Record<string, unknown>, unread: (key: string) => boolean, left: { n: number }): Record<string, unknown> {
  let copy: Record<string, unknown> | null = null;
  for (const key in object) {
    if (!unread(key)) continue;
    copy ??= {};
    left.n += sizeOf(object[key]) + key.length + 4;
  }
  if (!copy) return object;
  for (const key in object) if (!unread(key)) copy[key] = object[key];
  return copy;
}

/** A cached record without the fields nothing reads, and about how many characters went. */
function slimUnread(record: unknown): { record: unknown; left: number } {
  if (!isObject(record)) return { record, left: 0 };
  const left = { n: 0 };
  const type = record.type;
  const rec = without(record, (key) => UNREAD_FIELDS.has(key)
    || (type === 'file-history-snapshot' && key === 'snapshot')
    || (type === 'system' && key === 'hookInfos'), left);
  if (isObject(rec.message)) rec.message = without(rec.message, (key) => UNREAD_MESSAGE_FIELDS.has(key), left);
  if (isObject(rec.toolUseResult)) rec.toolUseResult = without(rec.toolUseResult, (key) => UNREAD_TOOL_RESULT_FIELDS.has(key), left);
  if (type === 'attachment' && isObject(rec.attachment) && rec.attachment.type !== 'queued_command') {
    rec.attachment = without(rec.attachment, (key) => !READ_ATTACHMENT_FIELDS.has(key), left);
  }
  return { record: rec, left: left.n };
}

// Records the CLI keeps for itself that nothing here reads, and not kept:
// Claude Code's copies of each API request (api-request-blob: 52 MB of one
// session's 359, 2026-11-05; api-request, api-request-shape). Leaving them out is the same for every read
// of a file, so a record's position stays what it was.
const UNREAD_RECORD_TYPES = new Set(['api-request-blob', 'api-request', 'api-request-shape']);

function parseLine(buf: Buffer, start: number, end: number, out: unknown[], where: { file: string; base: number } | null): number {
  counters.bytesParsed += end - start;
  const text = buf.toString('utf-8', start, end).trim();
  if (!text) return 0;
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return 0;
  }
  if (UNREAD_RECORD_TYPES.has((record as { type?: unknown } | null)?.type as string)) return 0;
  // Only a line that looks like it holds one is walked.
  const omitted = where && end - start > OMIT_DATA_OVER && text.includes('"base64"')
    ? slim(record, { file: where.file, offset: where.base + start, length: end - start })
    : 0;
  // Only what goes into the cache: a tail read (where === null) keeps every field.
  const slimmed = where ? slimUnread(record) : { record, left: 0 };
  out.push(slimmed.record);
  return end - start - omitted - slimmed.left;
}

// Every line of `buf` from `start`; `where` places them in the file. Returns
// the bytes kept and where the last whole line ended.
function parseLines(buf: Buffer, out: unknown[], where: { file: string; base: number } | null): { kept: number; consumed: number } {
  let kept = 0;
  let start = 0;
  for (;;) {
    const newline = buf.indexOf(0x0a, start);
    if (newline < 0) break;
    kept += parseLine(buf, start, newline, out, where);
    counters.bytesParsed += 1;
    start = newline + 1;
  }
  return { kept, consumed: start };
}

async function readFrom(filePath: string): Promise<readonly unknown[]> {
  let handle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    forget(filePath);
    return [];
  }
  counters.reads += 1;
  try {
    const st = await handle.stat();
    const headLen = Math.min(HEAD_BYTES, st.size);
    const head = Buffer.alloc(headLen);
    await handle.read(head, 0, headLen, 0);

    let entry = cache.get(filePath);
    if (entry) {
      let appendOnly = entry.dev === st.dev && entry.ino === st.ino && st.size >= entry.offset
        && head.subarray(0, entry.head.length).equals(entry.head);
      if (appendOnly && entry.offset > 0) {
        const prev = Buffer.alloc(1);
        await handle.read(prev, 0, 1, entry.offset - 1);
        appendOnly = prev[0] === 0x0a;
      }
      if (!appendOnly) entry = undefined;
    }
    if (!entry) entry = { dev: st.dev, ino: st.ino, head, offset: 0, records: [], kept: 0, counted: 0, readAt: 0, cold: false };
    if (entry.head.length < headLen) entry.head = head;

    // Whole lines go into the cache, a piece at a time; splitting on the
    // '\n' byte never cuts a UTF-8 sequence. A line longer than a piece
    // waits for the next one. A trailing unterminated line may still be
    // mid-write, so it is parsed for this read only (a malformed or
    // truncated one is skipped, as always) and re-read next time.
    let carry = Buffer.alloc(0);
    let position = entry.offset;
    while (position < st.size) {
      const piece = Buffer.alloc(Math.min(READ_CHUNK_BYTES, st.size - position));
      const { bytesRead } = await handle.read(piece, 0, piece.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const buf = carry.length ? Buffer.concat([carry, piece.subarray(0, bytesRead)]) : piece.subarray(0, bytesRead);
      const { kept, consumed } = parseLines(buf, entry.records, { file: filePath, base: entry.offset });
      entry.offset += consumed;
      entry.kept += kept;
      carry = Buffer.from(buf.subarray(consumed));
    }
    keep(filePath, entry, st.mtimeMs);

    const tail: unknown[] = [];
    if (carry.length) parseLine(carry, 0, carry.length, tail, null);
    return tail.length ? [...entry.records, ...tail] : entry.records;
  } finally {
    await handle.close();
  }
}

/** The data of a base64 block left out of a cached record, read back from its file; null when it's gone. */
export async function readOmittedData(where: OmittedData): Promise<string | null> {
  let handle;
  try {
    handle = await open(where.file, 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(where.length);
    const { bytesRead } = await handle.read(buf, 0, where.length, where.offset);
    let record: unknown;
    try {
      record = JSON.parse(buf.toString('utf-8', 0, bytesRead));
    } catch {
      return null;
    }
    let data: string | null = null;
    eachBase64(record, (block, index) => { if (index === where.index) data = block.data as string; });
    return data;
  } finally {
    await handle.close();
  }
}

/** The left-out data's place on a base64 block, if it was left out. */
export function omittedDataOf(block: unknown): OmittedData | null {
  const where = (block as { omittedData?: unknown } | null)?.omittedData;
  return where && typeof where === 'object' ? where as OmittedData : null;
}

// Tolerant JSONL reader: a transcript can be mid-write while we poll it, so
// a malformed or truncated trailing line is skipped rather than failing
// the whole read. The returned array may be shared with later calls; never
// mutate it.
export function readJsonlLines(filePath: string): Promise<readonly unknown[]> {
  const run = (inflight.get(filePath) ?? Promise.resolve([]))
    .catch(() => [])
    .then(() => readFrom(filePath));
  inflight.set(filePath, run);
  void run.finally(() => {
    if (inflight.get(filePath) === run) inflight.delete(filePath);
  }).catch(() => undefined);
  return run;
}

// A small answer worked out from a transcript's records (its permission
// mode, its open subagents, a turn left open), remembered while the file
// is the same: the poller asks these of every session every tick, and a
// transcript nobody is writing to then costs one stat instead of a read —
// and keeps no records in memory. Keyed by the file and `key`, one per
// question; a changed file (size, time, inode) works it out again.
type Remembered = { stamp: string; values: Map<string, unknown> };
const derived = new Map<string, Remembered>();

export async function readJsonlDerived<T>(filePath: string, key: string, derive: (records: readonly unknown[]) => T): Promise<T> {
  const st = await stat(filePath).catch(() => null);
  const stamp = st ? `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}` : 'missing';
  let remembered = derived.get(filePath);
  if (remembered?.stamp === stamp && remembered.values.has(key)) {
    counters.derivedHits += 1;
    derived.delete(filePath);
    derived.set(filePath, remembered);
    return remembered.values.get(key) as T;
  }
  counters.derivedMisses += 1;
  const value = derive(await readJsonlLines(filePath));
  if (!remembered || remembered.stamp !== stamp) remembered = { stamp, values: new Map() };
  remembered.values.set(key, value);
  derived.delete(filePath);
  derived.set(filePath, remembered);
  while (derived.size > TRANSCRIPT_DERIVED_MAX_FILES) derived.delete(derived.keys().next().value!);
  return value;
}

// Just the records in the last `bytes` of a file, for a check that only
// needs where a transcript ends (e.g. a usage-limit hit) and runs on every
// session often. The first line may be cut and is then skipped. null when
// the file can't be read.
export async function readTailRecords(filePath: string, bytes = 64 * 1024): Promise<unknown[] | null> {
  let handle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const records: unknown[] = [];
    const { consumed } = parseLines(buffer, records, null);
    if (consumed < buffer.length) parseLine(buffer, consumed, buffer.length, records, null);
    return records;
  } finally {
    await handle.close();
  }
}

// Just a file's first record (its first line, read up to `maxBytes`), for a
// check that only needs a transcript's header. null when the file can't be
// read or its first line isn't a whole JSON record within that.
export async function readFirstRecord(filePath: string, maxBytes = 256 * 1024): Promise<unknown> {
  let handle;
  try {
    handle = await open(filePath, 'r');
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    const end = buffer.subarray(0, bytesRead).indexOf(0x0a);
    return JSON.parse(buffer.toString('utf-8', 0, end < 0 ? bytesRead : end)) as unknown;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
