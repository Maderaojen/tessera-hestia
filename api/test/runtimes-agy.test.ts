import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agyRuntime, observeAgySession } from '../src/runtimes/agy.js';
import { agyDatabaseOpens, verifyAgyDatabase } from '../src/providers/agy-sqlite.js';

const ID = 'f4ce1dff-6f84-46af-b4ac-b11c631d69cd';
const OTHER = '6811bfb5-405a-48ff-a883-5f9a22e563a5';
const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function varint(value: number): number[] {
  const bytes: number[] = [];
  do { bytes.push((value & 127) | (value >= 128 ? 128 : 0)); value >>>= 7; } while (value);
  return bytes;
}
function bytes(field: number, value: Uint8Array | string): Buffer {
  const payload = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
  return Buffer.from([...varint(field * 8 + 2), ...varint(payload.length), ...payload]);
}
function number(field: number, value: number): Buffer { return Buffer.from([...varint(field * 8), ...varint(value)]); }
const timestamp = bytes(5, bytes(1, Buffer.concat([number(1, 1000), number(2, 0)])));
function fixture(cascadeId: string): { dir: string; file: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-reader-test-'));
  tempDirs.push(dir);
  const file = path.join(dir, `${ID}.db`);
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)');
  db.prepare('INSERT INTO trajectory_meta VALUES (?, ?)').run('trajectory', cascadeId);
  db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(0, 14, 3, Buffer.concat([timestamp, bytes(19, bytes(2, 'hello'))]));
  db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(1, 15, 3, Buffer.concat([timestamp, bytes(20, bytes(1, 'world'))]));
  db.close();
  return { dir, file };
}

describe('Agy 1.2.9 transcript identity', () => {
  it('accepts only an ID-matched SQLite transcript and reads its prose', async () => {
    const { dir, file } = fixture(ID);
    expect(verifyAgyDatabase(file, ID)).toBe('verified');
    expect(await agyRuntime.locateSessionFile({ cwd: '/unrelated', providerSessionId: ID, launchedAfter: new Date(0).toISOString(), conversationRoot: dir }))
      .toEqual({ status: 'resolved', file, identity: 'verified_metadata' });
    expect(await agyRuntime.parseTurns(file)).toEqual([{ index: 1, user: { text: 'hello', at: '1970-01-01T00:16:40.000Z' }, assistant: { text: 'world', at: '1970-01-01T00:16:40.000Z' } }]);
  });

  it('rejects a DB whose internal cascade ID conflicts with its filename', async () => {
    const { dir, file } = fixture(OTHER);
    expect(verifyAgyDatabase(file, ID)).toBe('ambiguous');
    expect(await agyRuntime.locateSessionFile({ cwd: dir, providerSessionId: ID, launchedAfter: new Date(0).toISOString(), conversationRoot: dir }))
      .toEqual({ status: 'ambiguous' });
    await expect(agyRuntime.parseMessages(file)).rejects.toThrow('identity is not verified');
  });

  it('does not infer an active ID from a same-cwd DB when the process has no matching fd', async () => {
    const { dir } = fixture(ID);
    // This test process is not agy; point it at the fixture root anyway.
    expect((await observeAgySession({ pid: process.pid, conversationRoot: dir })).status).toBe('pending');
  });
});

// fseventsd on quasar (2026-12-09): polling opened each open conversation's
// database several times a second. An unchanged one is read once.
describe('Agy database reads', () => {
  afterEach(() => { vi.useRealTimers(); });
  // Answers are reused only for files older than a couple of seconds (a
  // write in the same clock tick could look unchanged); move the clock on.
  const later = (seconds: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + seconds * 1000 });

  it('does not open an unchanged database again, and reads a changed one', async () => {
    const { file } = fixture(ID);
    later(10);
    expect(await agyRuntime.parseTurns(file)).toHaveLength(1);
    const opened = agyDatabaseOpens();
    for (let i = 0; i < 5; i++) {
      expect(await agyRuntime.parseTurns(file)).toHaveLength(1);
      expect(verifyAgyDatabase(file, ID)).toBe('verified');
    }
    expect(agyDatabaseOpens()).toBe(opened);
    vi.useRealTimers();
    const db = new DatabaseSync(file);
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(2, 14, 3, Buffer.concat([timestamp, bytes(19, bytes(2, 'again'))]));
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(3, 15, 3, Buffer.concat([timestamp, bytes(20, bytes(1, 'there'))]));
    db.close();
    // Just written: read live, not from what was kept.
    expect(await agyRuntime.parseTurns(file)).toHaveLength(2);
    later(10);
    expect(await agyRuntime.parseTurns(file)).toHaveLength(2);
    expect(agyDatabaseOpens()).toBeGreaterThan(opened);
  });

  it('hands out a copy, so a caller changing it does not change the next answer', async () => {
    const { file } = fixture(ID);
    later(10);
    const first = await agyRuntime.parseMessages(file);
    first.length = 0;
    expect(await agyRuntime.parseMessages(file)).toHaveLength(2);
  });
});

// Agy 1.2.17 stopping on its quota: an error step, no reply.
describe('Agy quota stop', () => {
  const at = (seconds: number) => bytes(5, bytes(1, Buffer.concat([number(1, seconds), number(2, 0)])));
  const shown = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h14m16s.';
  const quota = (seconds: number) => Buffer.concat([at(seconds), bytes(24, bytes(3, Buffer.concat([bytes(1, shown), bytes(2, `RESOURCE_EXHAUSTED (code 429): ${shown}`)])))]);
  const otherError = Buffer.concat([at(1100), bytes(24, bytes(3, Buffer.concat([bytes(1, 'Something else'), bytes(2, 'INTERNAL (code 500): Something else')])))]);
  function quotaFixture(steps: [type: number, payload: Buffer][]): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-quota-test-'));
    tempDirs.push(dir);
    const file = path.join(dir, `${ID}.db`);
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)');
    db.prepare('INSERT INTO trajectory_meta VALUES (?, ?)').run('trajectory', ID);
    steps.forEach(([type, payload], idx) => db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(idx, type, 3, payload));
    db.close();
    return file;
  }
  const user = (text: string, seconds: number) => Buffer.concat([at(seconds), bytes(19, bytes(2, text))]);
  const reply = (text: string, seconds: number) => Buffer.concat([at(seconds), bytes(20, bytes(1, text))]);

  it('ends the turn with what Agy showed, and reads the hit and its reset', async () => {
    const file = quotaFixture([[14, user('write the brief', 1000)], [17, quota(1001)]]);
    expect(await agyRuntime.parseTurns(file)).toEqual([{ index: 1, user: { text: 'write the brief', at: '1970-01-01T00:16:40.000Z' }, assistant: { text: shown, at: '1970-01-01T00:16:41.000Z' } }]);
    expect(await agyRuntime.isTurnComplete(file)).toEqual({ status: 'supported', value: true });
    expect(await agyRuntime.readLimitHit!(file)).toEqual({
      at: '1970-01-01T00:16:41.000Z', scope: 'unknown', limitType: 'individual_quota', model: null,
      resetsAt: new Date((1001 + 3600 + 14 * 60 + 16) * 1000).toISOString(), message: shown, ruleId: 'agy/individual-quota',
    });
  });

  it('says nothing once a later message is sent or answered, nor of other errors', async () => {
    const answered = quotaFixture([[14, user('a', 1000)], [17, quota(1001)], [14, user('b', 1002)], [15, reply('done', 1003)]]);
    expect(await agyRuntime.readLimitHit!(answered)).toBeNull();
    expect(await agyRuntime.isTurnComplete(answered)).toEqual({ status: 'unknown' });
    const waiting = quotaFixture([[14, user('a', 1000)], [17, quota(1001)], [14, user('b', 1002)]]);
    expect(await agyRuntime.readLimitHit!(waiting)).toBeNull();
    const other = quotaFixture([[14, user('a', 1000)], [17, otherError]]);
    expect(await agyRuntime.readLimitHit!(other)).toBeNull();
    expect(await agyRuntime.isTurnComplete(other)).toEqual({ status: 'unknown' });
  });
});

describe('Agy model (gen_metadata, 1.5.3)', () => {
  function modelFixture(calls: (Buffer | null)[], withTable = true): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-model-test-'));
    tempDirs.push(dir);
    const file = path.join(dir, `${ID}.db`);
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)');
    db.prepare('INSERT INTO trajectory_meta VALUES (?, ?)').run('trajectory', ID);
    if (withTable) {
      db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER NOT NULL DEFAULT 0)');
      calls.forEach((call, idx) => db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(idx, call));
    }
    db.close();
    return file;
  }
  // One model call: field 1 holds the id in 19 and the label in 21.
  const call = (id: string | null, label: string | null) => bytes(1, Buffer.concat([
    bytes(3, 'other'), ...(id ? [bytes(19, id)] : []), ...(label ? [bytes(21, label)] : []),
  ]));

  it("reads the latest call's label, else its id", async () => {
    const file = modelFixture([call('gemini-3.6-flash', 'Gemini 3.6 Flash (High)'), call('gemini-4-argon-trial', 'Gemini 4 Argon (Medium)')]);
    expect(await agyRuntime.readModel!(file)).toBe('Gemini 4 Argon (Medium)');
    expect(await agyRuntime.readModel!(modelFixture([call('gemini-4-argon-trial', null)]))).toBe('gemini-4-argon-trial');
  });

  it('skips calls that name nothing or cannot be decoded', async () => {
    const file = modelFixture([call('gemini-3.6-flash', null), call(null, null), Buffer.from([0xff, 0xff])]);
    expect(await agyRuntime.readModel!(file)).toBe('gemini-3.6-flash');
  });

  it('says nothing before the first call, or without the table', async () => {
    expect(await agyRuntime.readModel!(modelFixture([]))).toBeNull();
    expect(await agyRuntime.readModel!(modelFixture([], false))).toBeNull();
  });
});

describe('Agy turns that were stopped (1.5.3 steps)', () => {
  const at = (seconds: number) => bytes(5, bytes(1, Buffer.concat([number(1, seconds), number(2, 0)])));
  function stepsFixture(steps: [type: number, status: number, payload: Buffer][]): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-stop-test-'));
    tempDirs.push(dir);
    const file = path.join(dir, `${ID}.db`);
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)');
    db.prepare('INSERT INTO trajectory_meta VALUES (?, ?)').run('trajectory', ID);
    steps.forEach(([type, status, payload], idx) => db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(idx, type, status, payload));
    db.close();
    return file;
  }
  const user = (text: string, s: number): [number, number, Buffer] => [14, 3, Buffer.concat([at(s), bytes(19, bytes(2, text))])];
  // A reply: its text in 20.1, how it ended in 20.12 (2 finished, 16 stopped).
  const reply = (text: string, s: number, ended = 2): [number, number, Buffer] => [15, 3, Buffer.concat([at(s), bytes(20, Buffer.concat([...(text ? [bytes(1, text)] : []), number(12, ended)]))])];
  const tool = (status: number, s: number): [number, number, Buffer] => [132, status, at(s)];

  it('marks a reply stopped mid-way (Esc, Ctrl-C, /exit), keeping what it had written', async () => {
    const file = stepsFixture([user('write a poem', 1000), reply('RIVER-1: Born of', 1001, 16), user('and the lake?', 1010), reply('A lake.', 1011)]);
    const turns = await agyRuntime.parseTurns(file);
    expect(turns.map((turn) => [turn.user.text, turn.assistant.text, turn.assistant.interrupted ?? false])).toEqual([
      ['write a poem', 'RIVER-1: Born of', true],
      ['and the lake?', 'A lake.', false],
    ]);
  });

  it('marks a turn the user ended at a tool approval (No, cancel / Esc)', async () => {
    const denied = stepsFixture([user('touch a.txt', 1000), reply('', 1001), tool(7, 1002), user('curl it', 1010), reply('', 1011), tool(6, 1012)]);
    const turns = await agyRuntime.parseTurns(denied);
    expect(turns.map((turn) => [turn.user.text, turn.assistant.text, turn.assistant.interrupted])).toEqual([
      ['touch a.txt', '', true],
      ['curl it', '', true],
    ]);
  });

  it('does not mark one Agy carried on with after a denial', async () => {
    const answered = stepsFixture([user('touch a.txt', 1000), reply('', 1001), tool(7, 1002), reply('You declined; nothing was created.', 1003)]);
    const turns = await agyRuntime.parseTurns(answered);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.assistant).toMatchObject({ text: 'You declined; nothing was created.' });
    expect(turns[0]!.assistant.interrupted).toBeUndefined();
  });

  // 1.5.20 (a live conversation, 2026-11-29): an auto-approved read_file of a
  // missing file also ends with status 7; Agy then went on with dozens of
  // tool calls and text-less reply steps, the turn still running.
  it('does not mark a turn Agy went on working in after a failed or denied tool', async () => {
    const steps = [user('scaffold it', 1000), reply('', 1001), tool(7, 1002), tool(3, 1003), reply('', 1004), tool(3, 1005)];
    // Still working: no turn reads as stopped.
    const working = await agyRuntime.parseTurns(stepsFixture(steps));
    expect(working.filter((turn) => turn.assistant.interrupted)).toEqual([]);
    // Then finished: an ordinary turn.
    const finished = await agyRuntime.parseTurns(stepsFixture([...steps, reply('Scaffolded.', 1006)]));
    expect(finished.map((turn) => [turn.assistant.text, turn.assistant.interrupted ?? false])).toEqual([['Scaffolded.', false]]);
  });

  // 1.5.23 (live conversations, 2026-12-03): an ordinary runtime tool failure
  // (read_file of a missing file, edit_file mismatch) has error details (field
  // 31) and never waited for user approval (no status 9 in metadata 5.26), so
  // even at the very end of the DB while the model thinks for several seconds
  // it must not read as interrupted — and the turn must stay structurally open.
  const statusHistory = (statuses: number[]) => bytes(26, Buffer.concat(statuses.map((st) => bytes(1, number(1, st)))));
  const metaAt = (s: number, statuses: number[]) => bytes(5, Buffer.concat([bytes(1, Buffer.concat([number(1, s), number(2, 0)])), statusHistory(statuses)]));
  const toolWith = (status: number, s: number, statuses: number[], err?: string): [number, number, Buffer] => [
    132, status, Buffer.concat([metaAt(s, statuses), ...(err ? [bytes(31, bytes(2, err))] : [])]),
  ];
  const replyWithTools = (text: string, s: number): [number, number, Buffer] => [
    15, 3, Buffer.concat([at(s), bytes(20, Buffer.concat([...(text ? [bytes(1, text)] : []), bytes(7, bytes(2, 'read_file')), number(12, 2)]))]),
  ];

  it('does not mark an ordinary runtime tool error as interrupted even at the tail, and keeps the turn open', async () => {
    const file = stepsFixture([
      user('continue', 1000),
      replyWithTools('', 1001),
      toolWith(7, 1002, [1, 2, 7], 'file does not exist'),
    ]);
    expect(await agyRuntime.parseTurns(file)).toEqual([]);
    expect(await agyRuntime.isTurnComplete(file)).toEqual({ status: 'supported', value: false });
    expect(await agyRuntime.openTurnAtEnd!(file)).toEqual({ openedBy: 'user', at: '1970-01-01T00:16:40.000Z' });
  });

  it('still marks a real user permission denial (status 9 -> 7) as interrupted and not open', async () => {
    const file = stepsFixture([
      user('inspect tmux', 1000),
      replyWithTools('', 1001),
      toolWith(7, 1002, [1, 2, 9, 2, 7], 'permission check failed: user denied permission to run command'),
    ]);
    expect(await agyRuntime.parseTurns(file)).toEqual([{
      index: 1,
      user: { text: 'inspect tmux', at: '1970-01-01T00:16:40.000Z' },
      assistant: { text: '', at: '1970-01-01T00:16:42.000Z', interrupted: true },
    }]);
    expect(await agyRuntime.openTurnAtEnd!(file)).toBeNull();
    expect(await agyRuntime.isTurnComplete(file)).toEqual({ status: 'unknown' });
  });

  it('clears a canceled tool stop mark as soon as an active step (status 8 generating / 2 running) follows', async () => {
    const file = stepsFixture([
      user('check logs', 1000),
      replyWithTools('', 1001),
      tool(6, 1002),
      [15, 8, at(1003)],
    ]);
    expect(await agyRuntime.parseTurns(file)).toEqual([]);
    expect(await agyRuntime.isTurnComplete(file)).toEqual({ status: 'supported', value: false });
    expect(await agyRuntime.openTurnAtEnd!(file)).toEqual({ openedBy: 'user', at: '1970-01-01T00:16:40.000Z' });
  });

  it('keeps a turn with interim progress text and tool calls open until the final text reply arrives', async () => {
    const mid = stepsFixture([
      user('build panel', 1000),
      replyWithTools('Backend done; creating panel.', 1001),
      tool(3, 1002),
    ]);
    expect(await agyRuntime.isTurnComplete(mid)).toEqual({ status: 'supported', value: false });
    expect(await agyRuntime.openTurnAtEnd!(mid)).toEqual({ openedBy: 'user', at: '1970-01-01T00:16:40.000Z' });

    const done = stepsFixture([
      user('build panel', 1000),
      replyWithTools('Backend done; creating panel.', 1001),
      tool(3, 1002),
      reply('Panel ready.', 1005),
    ]);
    expect(await agyRuntime.openTurnAtEnd!(done)).toBeNull();
    expect(await agyRuntime.isTurnComplete(done)).toEqual({ status: 'unknown' });
  });

  it('leaves tool calls that ran, and replies that finished, as they were', async () => {
    const ran = stepsFixture([user('touch a.txt', 1000), reply('', 1001), tool(3, 1002), reply('Created a.txt.', 1003)]);
    expect((await agyRuntime.parseTurns(ran)).map((turn) => [turn.assistant.text, turn.assistant.interrupted ?? false])).toEqual([['Created a.txt.', false]]);
  });

  it('reads turn start timestamps only from completed real user steps and marks bang commands unrecorded', async () => {
    const file = stepsFixture([
      user('first prompt', 1000),
      reply('first reply', 1001),
      [14, 3, Buffer.concat([at(1002), bytes(19, bytes(2, '<local-command-caveat>wrapper</local-command-caveat>'))])],
      [14, 2, Buffer.concat([at(1003), bytes(19, bytes(2, 'pending step'))])],
      tool(3, 1004),
      user('second prompt', 1005),
      reply('second reply', 1006),
    ]);
    expect(agyRuntime.delivery?.bangUnrecorded).toBe(true);
    expect(await agyRuntime.parseTurnStarts!(file)).toEqual([
      new Date(1000 * 1000).toISOString(),
      new Date(1005 * 1000).toISOString(),
    ]);
  });
});

// Compaction (1.5.23, a real 3051-step conversation): a step of type 23 per
// compaction, its summary in field 30.5 wrapped in <summary>; the one a
// later compaction replaced is status 5 without field 30.
describe('Agy compactions (step_type 23, 1.5.23)', () => {
  it('reads each one oldest first, the summary unwrapped, a replaced one without its summary', async () => {
    const { file } = fixture(ID);
    const db = new DatabaseSync(file);
    const at = (seconds: number) => bytes(5, bytes(1, Buffer.concat([number(1, seconds), number(2, 0)])));
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(5, 23, 5, at(2000));
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(9, 23, 3, Buffer.concat([at(3000), bytes(30, Buffer.concat([number(1, 5), bytes(5, '<summary>\n### 1. Task Overview\nkept\n</summary>')]))]));
    db.close();
    expect(await agyRuntime.parseCompactions!(file)).toEqual([
      { id: 'agy-step-5', at: '1970-01-01T00:33:20.000Z', summary: null },
      { id: 'agy-step-9', at: '1970-01-01T00:50:00.000Z', summary: '### 1. Task Overview\nkept' },
    ]);
  });

  it('a conversation never compacted has none', async () => {
    expect(await agyRuntime.parseCompactions!(fixture(ID).file)).toEqual([]);
  });
});
