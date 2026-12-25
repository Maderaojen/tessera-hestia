import { statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UUID_SHAPE } from '../records/ids.js';
import { isWrapper, type Msg } from './msg.js';
import type { OpenTurn, TranscriptCompaction } from './types.js';

// Wait briefly on transient SQLite write locks while Agy flushes a step so
// transcriptWatch reads don't mistake SQLITE_BUSY for an unverified database.
const READ_ONLY_DB_OPTS = { readOnly: true, timeout: 200 } as const;

// What was read from each database, kept while the database and its WAL
// are unchanged. Polling asks the same few questions of a conversation's
// database several times a second; each answer used to open it twice (the
// identity check, then the read), and each open touches the .db, -wal,
// -shm and -journal files (fseventsd on quasar, 2026-12-09: ~2,500 lookups
// a minute per open conversation). An answer is reused only when the
// files' identity, size and change time are what they were when it was
// read, and only once they are older than RACY_MS: a write in the same
// clock tick as a read can leave all of them unchanged ("racy git").
const RACY_MS = 2_000;
const CACHED_FILES = 64;
type Answers = { signature: string; values: Map<string, unknown> };
const answers = new Map<string, Answers>();
let opens = 0;

/** How many times an Agy database has been opened (tests and measurements). */
export function agyDatabaseOpens(): number { return opens; }

/** The database's and its WAL's identity, size and change time; null when too recent to trust. */
function signatureOf(file: string): string | null {
  const parts: string[] = [];
  const now = Date.now();
  for (const name of [file, `${file}-wal`]) {
    let stat;
    try { stat = statSync(name, { bigint: true }); } catch { parts.push('-'); continue; }
    if (now - Number(stat.mtimeMs) < RACY_MS || now - Number(stat.ctimeMs) < RACY_MS) return null;
    parts.push(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`);
  }
  return parts.join('|');
}

/** `read()`'s answer for `key`, reused while the database is unchanged (see `answers`). */
function remembered<T>(file: string, key: string, read: () => T): T {
  const signature = signatureOf(file);
  if (signature === null) { answers.delete(file); return read(); }
  let entry = answers.get(file);
  if (!entry || entry.signature !== signature) {
    answers.delete(file);
    entry = { signature, values: new Map() };
  }
  if (entry.values.has(key)) {
    // Most recently used last, so the oldest is dropped first.
    answers.delete(file); answers.set(file, entry);
    return structuredClone(entry.values.get(key)) as T;
  }
  const value = read();
  entry.values.set(key, structuredClone(value));
  answers.delete(file); answers.set(file, entry);
  while (answers.size > CACHED_FILES) answers.delete(answers.keys().next().value!);
  return value;
}

/** Verify filename and the single trajectory_meta.cascade_id row in read-only mode. */
export function verifyAgyDatabase(file: string, expectedId: string): 'verified' | 'not_found' | 'ambiguous' {
  if (!UUID_SHAPE.test(expectedId) || path.basename(file) !== `${expectedId}.db`) return 'ambiguous';
  try {
    if (!statSync(file).isFile()) return 'ambiguous';
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return 'not_found';
    return 'ambiguous';
  }
  // A failed read (busy, vanished) is answered but never remembered.
  try {
    return remembered(file, 'verify', () => readVerification(file, expectedId));
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return 'not_found';
    return 'ambiguous';
  }
}

function readVerification(file: string, expectedId: string): 'verified' | 'ambiguous' {
  let db: DatabaseSync | null = null;
  try {
    opens++;
    db = new DatabaseSync(file, READ_ONLY_DB_OPTS);
    const rows = db.prepare('SELECT cascade_id FROM trajectory_meta').all();
    return rows.length === 1 && rows[0]?.cascade_id === expectedId ? 'verified' : 'ambiguous';
  } finally {
    db?.close();
  }
}

type WireField = { number: number; value: bigint | Buffer };

/** Minimal protobuf wire decoder for the two observed Agy 1.2.9 text fields. */
function fields(buffer: Buffer): WireField[] {
  let offset = 0;
  const readVarint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n && offset < buffer.length; shift += 7n) {
      const byte = buffer[offset++]!;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
    throw new Error('Invalid Agy protobuf varint');
  };
  const result: WireField[] = [];
  while (offset < buffer.length) {
    const key = Number(readVarint());
    const number = key >>> 3;
    const wireType = key & 7;
    if (number < 1) throw new Error('Invalid Agy protobuf field');
    if (wireType === 0) result.push({ number, value: readVarint() });
    else if (wireType === 1 || wireType === 5) {
      const size = wireType === 1 ? 8 : 4;
      if (offset + size > buffer.length) throw new Error('Truncated Agy protobuf field');
      offset += size;
    } else if (wireType === 2) {
      const size = Number(readVarint());
      if (!Number.isSafeInteger(size) || size < 0 || offset + size > buffer.length) throw new Error('Truncated Agy protobuf field');
      result.push({ number, value: buffer.subarray(offset, offset + size) });
      offset += size;
    } else throw new Error('Unsupported Agy protobuf wire type');
  }
  return result;
}

function child(buffer: Buffer, field: number): Buffer | null {
  const value = fields(buffer).find((item) => item.number === field && Buffer.isBuffer(item.value))?.value;
  return Buffer.isBuffer(value) ? value : null;
}

function textAt(buffer: Buffer, outerField: number, innerField: number): string | null {
  const nested = child(buffer, outerField);
  const value = nested && child(nested, innerField);
  return value ? value.toString('utf8').trim() : null;
}

function timestampAt(payload: Buffer): string | null {
  // Step metadata field 5 contains create_time in field 1 (protobuf Timestamp).
  const metadata = child(payload, 5);
  const stamp = metadata && child(metadata, 1);
  if (!stamp) return null;
  const parts = fields(stamp);
  const seconds = parts.find((part) => part.number === 1)?.value;
  const nanos = parts.find((part) => part.number === 2)?.value;
  if (typeof seconds !== 'bigint' || typeof nanos !== 'bigint') return null;
  const millis = Number(seconds) * 1000 + Math.floor(Number(nanos) / 1_000_000);
  if (!Number.isSafeInteger(millis)) return null;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// How a reply ended, field 20.12 of its step (Agy 1.5.3, isolated tmux,
// 2026-11-13): 2 when it finished, 16 when it was stopped — Esc or Ctrl-C
// mid-reply, or /exit — with what was written so far as its text. A reply
// stopped before its first word writes no step at all.
const REPLY_STOPPED = 16n;

// A tool call's step (1.5.3): status 3 when it ran, 7 when the user chose
// "No, cancel" at its approval (or when an auto-approved tool failed at
// runtime — distinguished below), 6 when they pressed Esc or a command was
// canceled. Active statuses while Agy is still working on a step (1.5.23):
// 1 pending, 2 running, 8 generating (reply step 15), 9 waiting for approval.
const AGY_TOOL_STEP = 132;
const TOOL_DENIED = 7;
const TOOL_CANCELLED = 6;
const STEP_WAITING_FOR_USER = 9n;
const STEP_ACTIVE_STATUSES = new Set([1, 2, 8, 9]);
const USER_DENIAL_ERROR = /\b(?:user denied|user declined|denied by user|declined by user|permission denied by user)\b/i;

function replyInterrupted(payload: Buffer): boolean {
  const reply = child(payload, 20);
  if (!reply) return false;
  try {
    return fields(reply).some((field) => field.number === 12 && field.value === REPLY_STOPPED);
  } catch {
    return false;
  }
}

/** Whether a reply step (15) carries tool calls (field 20.7), meaning the turn continues. */
function replyHasToolCalls(payload: Buffer): boolean {
  const reply = child(payload, 20);
  if (!reply) return false;
  try {
    return fields(reply).some((field) => field.number === 7);
  } catch {
    return false;
  }
}

/** Whether metadata field 5.26 recorded status 9 (waiting for user approval). */
function stepAwaitedUser(payload: Buffer): boolean {
  try {
    const metadata = child(payload, 5);
    const history = metadata && child(metadata, 26);
    if (!history) return false;
    return fields(history).some((entry) => Buffer.isBuffer(entry.value)
      && fields(entry.value).some((part) => part.number === 1 && part.value === STEP_WAITING_FOR_USER));
  } catch {
    return false;
  }
}

function toolErrorText(payload: Buffer): string | null {
  try {
    const details = child(payload, 31);
    if (!details) return null;
    return child(details, 2)?.toString('utf8').trim() || child(details, 3)?.toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * A tool that failed at runtime without waiting for user approval (1.5.20 /
 * 1.5.23: read_file of a missing file, edit_file target mismatch, unknown tool,
 * search_web failure) ends with status 7, the same status as "No, cancel". Its
 * payload carries error details (field 31) with no status 9 in 5.26 and no
 * user-denial error text. A real user denial (status 9 -> 7, or a minimal
 * payload with no error details) returns false.
 */
function isOrdinaryToolError(payload: Buffer): boolean {
  if (stepAwaitedUser(payload)) return false;
  const err = toolErrorText(payload);
  return err !== null && !USER_DENIAL_ERROR.test(err);
}

/** Open a verified Agy SQLite database read-only, closing it afterwards. */
function withVerifiedAgyDb<T>(
  file: string,
  key: string,
  fallback: T,
  read: (db: DatabaseSync) => T,
  throwIfUnverified = false,
): T {
  try { if (!statSync(file).isFile()) return fallback; }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return fallback;
    throw error;
  }
  const id = path.basename(file).replace(/\.db$/, '');
  if (verifyAgyDatabase(file, id) !== 'verified') {
    if (throwIfUnverified) throw new Error('Agy transcript identity is not verified');
    return fallback;
  }
  return remembered(file, key, () => {
    let db: DatabaseSync | null = null;
    try {
      opens++;
      db = new DatabaseSync(file, READ_ONLY_DB_OPTS);
      return read(db);
    } finally {
      db?.close();
    }
  });
}

/** Read only prose rows from the observed Agy 1.2.9 steps schema. */
export function readAgyMessages(file: string): Msg[] {
  return withVerifiedAgyDb(file, 'messages', [], (db) => {
    const rows = db.prepare('SELECT step_type, status, step_payload FROM steps ORDER BY idx').all();
    const messages: Msg[] = [];
    // Where a tool's denial or cancel put its stop mark in this turn, if it did.
    let stoppedAt: number | null = null;
    for (const row of rows) {
      const payload = row.step_payload instanceof Uint8Array ? Buffer.from(row.step_payload) : null;
      // A tool call the user turned down (status 7: "No, cancel") or left
      // with Esc (6) ends the turn there, as an interrupt does (1.5.3) —
      // unless Agy goes on after it. An ordinary runtime tool error (status 7
      // with error details and no approval wait) never marks the turn stopped;
      // and any later step of the turn — completed (3) or actively running /
      // generating (1, 2, 8, 9) — clears an earlier stop mark immediately.
      if (row.step_type === AGY_TOOL_STEP && (row.status === TOOL_DENIED || row.status === TOOL_CANCELLED)) {
        if (row.status === TOOL_DENIED && payload && isOrdinaryToolError(payload)) {
          if (stoppedAt !== null) {
            messages.splice(stoppedAt, 1);
            stoppedAt = null;
          }
          continue;
        }
        if (stoppedAt === null) {
          stoppedAt = messages.length;
          messages.push({ role: 'assistant', text: '', ts: payload ? timestampAt(payload) : null, interrupted: true });
        }
        continue;
      }
      if (stoppedAt !== null && row.step_type !== AGY_USER_STEP && (row.status === 3 || STEP_ACTIVE_STATUSES.has(Number(row.status)))) {
        messages.splice(stoppedAt, 1);
        stoppedAt = null;
      }
      if (row.status !== 3 || !payload) continue;
      // Stopped on its quota: what Agy showed is the turn's reply, as a
      // Claude or Codex limit message is (readAgyQuotaStop below).
      const quota = row.step_type === AGY_ERROR_STEP ? quotaError(payload) : null;
      if (quota) {
        messages.push({ role: 'assistant', text: quota.message, ts: quota.at });
        continue;
      }
      const role = row.step_type === 14 ? 'user' : row.step_type === 15 ? 'assistant' : null;
      if (!role) continue;
      // A new message starts a new turn: a stop mark before it stays.
      if (role === 'user') stoppedAt = null;
      const value = textAt(payload, role === 'user' ? 19 : 20, role === 'user' ? 2 : 1);
      const stopped = role === 'assistant' && replyInterrupted(payload);
      if ((!value && !stopped) || (value && isWrapper(value))) continue;
      if (role === 'assistant' && value && stoppedAt !== null) {
        messages.splice(stoppedAt, 1);
        stoppedAt = null;
      }
      if (value) messages.push({ role, text: value, ts: timestampAt(payload) });
      if (stopped) messages.push({ role: 'assistant', text: '', ts: timestampAt(payload), interrupted: true });
    }
    return messages;
  }, true);
}

// A compaction (Agy 1.5.23, a real 3051-step conversation, 2026-12-04): the
// run's settings say TRAJECTORY_COMPACTION_ROLLING_CHECKPOINT; near a full
// context Agy writes a step of type 23 whose field 30.5 is the summary the
// model goes on from ("<summary>\nRESUMING MY OWN TASK IN PROGRESS…"). A
// later one turns the one before to status 5 and drops its field 30.
const AGY_COMPACTION_STEP = 23;

/** Each compaction in an Agy database, oldest first (TranscriptAdapter.parseCompactions). */
export function readAgyCompactions(file: string): TranscriptCompaction[] {
  return withVerifiedAgyDb(file, 'compactions', [], (db) => {
    const rows = db.prepare('SELECT idx, step_payload FROM steps WHERE step_type = ? ORDER BY idx').all(AGY_COMPACTION_STEP);
    const compactions: TranscriptCompaction[] = [];
    for (const row of rows) {
      if (!(row.step_payload instanceof Uint8Array)) continue;
      const payload = Buffer.from(row.step_payload);
      const at = timestampAt(payload);
      if (!at) continue;
      const text = textAt(payload, 30, 5);
      const summary = text ? text.replace(/^<summary>\s*/, '').replace(/\s*<\/summary>$/, '') : null;
      compactions.push({ id: `agy-step-${String(row.idx)}`, at, summary: summary || null });
    }
    return compactions;
  });
}

/**
 * When each real user turn started in an Agy database (1.5.23): the create_time
 * of every non-wrapper user step (step_type 14, status 3). Agy writes this row
 * as soon as a prompt starts a turn and writes none for local `!` or `/` commands.
 */
export function readAgyTurnStarts(file: string): string[] {
  return withVerifiedAgyDb(file, 'turnStarts', [], (db) => {
    const rows = db.prepare('SELECT step_payload FROM steps WHERE step_type = ? AND status = 3 ORDER BY idx').all(AGY_USER_STEP);
    const starts: string[] = [];
    for (const row of rows) {
      if (!(row.step_payload instanceof Uint8Array)) continue;
      const payload = Buffer.from(row.step_payload);
      const value = textAt(payload, 19, 2);
      if (!value || isWrapper(value)) continue;
      const ts = timestampAt(payload);
      if (ts) starts.push(ts);
    }
    return starts;
  });
}

/**
 * Whether Agy's latest turn is still structurally in progress (1.5.23):
 * an active step (status 1/2/8/9), a reply step carrying tool calls (20.7),
 * or a tool step that ran / failed at runtime with no final reply after it.
 * A bare user message with no step after it returns null (an Esc before the
 * first word writes no step at all), as does a final text reply, stopped
 * reply, user denial/cancel, or quota stop.
 */
export function readAgyOpenTurn(file: string): OpenTurn | null {
  return withVerifiedAgyDb(file, 'openTurn', null, (db) => {
    const rows = db.prepare('SELECT step_type, status, step_payload FROM steps ORDER BY idx').all();
    let sawUser = false;
    let userAt: string | null = null;
    let open = false;
    for (const row of rows) {
      const payload = row.step_payload instanceof Uint8Array ? Buffer.from(row.step_payload) : null;
      if (row.step_type === AGY_USER_STEP && row.status === 3 && payload) {
        const value = textAt(payload, 19, 2);
        if (value && !isWrapper(value)) {
          sawUser = true;
          userAt = timestampAt(payload);
          open = false;
        }
        continue;
      }
      if (!sawUser) continue;
      if (row.step_type === AGY_ERROR_STEP && row.status === 3 && payload && quotaError(payload)) {
        open = false;
        continue;
      }
      if (STEP_ACTIVE_STATUSES.has(Number(row.status))) {
        open = true;
        continue;
      }
      if (row.step_type === AGY_REPLY_STEP && row.status === 3 && payload) {
        if (replyHasToolCalls(payload)) open = true;
        else if (textAt(payload, 20, 1) || replyInterrupted(payload)) open = false;
        continue;
      }
      if (row.step_type === AGY_TOOL_STEP) {
        if (row.status === 3 || (row.status === TOOL_DENIED && payload && isOrdinaryToolError(payload))) open = true;
        else if (row.status === TOOL_DENIED || row.status === TOOL_CANCELLED) open = false;
      }
    }
    return open ? { openedBy: 'user', at: userAt } : null;
  });
}

// Agy 1.2.17 stopping on its quota, as its database records it: no reply,
// but an error step (step_type 17) after the user's message, whose payload
// field 24.3 holds the shown message (1) and the API's own words (2):
//   1: "Individual quota reached. Please upgrade … Resets in 1h14m16s."
//   2: "RESOURCE_EXHAUSTED (code 429): Individual quota reached. …"
// The reset is only said relative to the step's own time.
const AGY_ERROR_STEP = 17;
const AGY_USER_STEP = 14;
const AGY_REPLY_STEP = 15;
const QUOTA = /RESOURCE_EXHAUSTED \(code 429\)/;
const RESETS_IN = /Resets in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/;

export type AgyQuotaStop = { at: string | null; message: string; resetsAt: string | null };

function errorTexts(payload: Buffer): { shown: string | null; api: string | null } {
  const details = child(payload, 24);
  const error = details && child(details, 3);
  if (!error) return { shown: null, api: null };
  const text = (field: number) => child(error, field)?.toString('utf8').trim() || null;
  return { shown: text(1), api: text(2) };
}

function quotaError(payload: Buffer): AgyQuotaStop | null {
  const { shown, api } = errorTexts(payload);
  if (!api || !QUOTA.test(api)) return null;
  const at = timestampAt(payload);
  const message = shown ?? api;
  return { at, message, resetsAt: resetAfter(message, at) };
}

function resetAfter(message: string, at: string | null): string | null {
  const m = RESETS_IN.exec(message);
  if (!m || !at || !(m[1] || m[2] || m[3])) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return new Date(Date.parse(at) + seconds * 1000).toISOString();
}

/**
 * The last turn's end, when Agy stopped it on its quota: the error step
 * after the last user message, with no reply after it. null otherwise (a
 * turn still going, answered, or failed some other way).
 */
export function readAgyQuotaStop(file: string): AgyQuotaStop | null {
  return withVerifiedAgyDb(file, 'quotaStop', null, (db) => {
    const rows = db.prepare('SELECT step_type, status, step_payload FROM steps ORDER BY idx').all();
    let stop: AgyQuotaStop | null = null;
    for (const row of rows) {
      if (row.step_type === AGY_USER_STEP || row.step_type === AGY_REPLY_STEP) stop = null;
      if (row.step_type !== AGY_ERROR_STEP || !(row.step_payload instanceof Uint8Array)) continue;
      stop = quotaError(Buffer.from(row.step_payload)) ?? stop;
    }
    return stop;
  });
}

/**
 * The model of the conversation's latest generation, as Agy names it: each
 * row of `gen_metadata` is one model call, its `data` field 1 holding the
 * model's label in 21 ("Gemini 4 Argon (Medium)", Agy 1.5.3, the name its
 * status bar and /model show) and its id in 19 ("gemini-4-argon-trial").
 * Older conversations (seen in an August one) have only the id; some rows
 * neither. null when none is recorded yet.
 */
export function readAgyModel(file: string): string | null {
  return withVerifiedAgyDb(file, 'model', null, (db) => {
    try {
      const rows = db.prepare('SELECT data FROM gen_metadata ORDER BY idx DESC').all();
      for (const row of rows) {
        if (!(row.data instanceof Uint8Array)) continue;
        try {
          const call = child(Buffer.from(row.data), 1);
          if (!call) continue;
          const name = (field: number) => child(call, field)?.toString('utf8').trim() || null;
          const model = name(21) ?? name(19);
          if (model) return model;
        } catch { /* a row this reader can't decode: an older one may say */ }
      }
      return null;
    } catch {
      // No gen_metadata table (an older schema): not recorded.
      return null;
    }
  });
}
