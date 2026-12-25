import { randomUUID } from 'node:crypto';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeFileAtomicWith } from '@maderaojen/json-file-store';
import { REGISTRY_PATH } from '../config.js';
import * as projectStore from '../project-store/index.js';
import * as sessionStream from '../streams/session-stream.js';
import { isTrashed, type ManagedSession } from '../records/types.js';
import { backUpArchives, backupDir } from '../dialogue/archive-backup.js';
import { encodeSession, migrateLoadedRegistry, REGISTRY_SCHEMA_VERSION } from './migrations.js';

// The registry's memory and its file (registry.json) move together: a change
// is visible to readers and published only once it is on disk. A failed
// write throws to its caller and leaves memory exactly as it was, so memory
// and disk never disagree.

let sessions: ReadonlyMap<string, ManagedSession> = new Map();
let loaded = false;
let loading: Promise<void> | null = null;
// Every change runs after the previous one has been written, each against
// the sessions that write left, so no change is computed from a state
// another one is about to replace (no lost updates), and the file receives
// the writes in order.
let changes: Promise<unknown> = Promise.resolve();
// Changes chained behind one still running, not started yet: for tests to see the queue.
let waiting = 0;

export async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  if (loading) return loading;
  loading = load();
  try {
    await loading;
    loaded = true;
  } finally {
    loading = null;
  }
}

/** A temporary file this old is no write under way: what a process killed in the middle of one left (tens of MB each). */
const LEFTOVER_MS = 60 * 60_000;

/** Takes away the temporary files cut-off writes left beside the registry (json-file-store's `registry.json.<uuid>.tmp`). */
async function removeLeftovers(): Promise<void> {
  const dir = path.dirname(REGISTRY_PATH);
  const leftover = new RegExp(`^${path.basename(REGISTRY_PATH).replaceAll('.', '\\.')}\\.[0-9a-f-]{36}\\.tmp$`);
  for (const name of (await readdir(dir)).filter((each) => leftover.test(each))) {
    const file = path.join(dir, name);
    if (Date.now() - (await stat(file)).mtimeMs < LEFTOVER_MS) continue;
    await rm(file, { force: true });
    console.log(`[registry] removed ${name}, left by a write that was cut off`);
  }
}

async function load(): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(REGISTRY_PATH, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  const migrated = await migrateLoadedRegistry(JSON.parse(raw) as unknown[]);
  const numberCounts = new Map<string, number>();
  for (const session of migrated.sessions) numberCounts.set(session.projectId, (numberCounts.get(session.projectId) ?? 0) + 1);
  await projectStore.seedSessionNumbers(numberCounts);
  const next = new Map(migrated.sessions.map((session) => [session.id, shareActiveTurns(session)]));
  // Written back before anyone sees it, so a failed write leaves the old
  // file and nothing half-migrated in memory; the next caller reloads. The
  // file as it was is copied to STATE_DIR/backups/registry-v<version>-<time>/
  // first (dialogue/archive-backup.ts); a failed copy writes nothing and throws
  // the same way.
  if (migrated.changed) {
    const backup = backupDir(`registry-v${REGISTRY_SCHEMA_VERSION}`, new Date());
    try {
      await backUpArchives(backup, [], [REGISTRY_PATH]);
    } catch (err) {
      console.error(`[registry] registry_migration_backup_failed: registry.json left as it was, tried again at the next load backup=${backup}`, err);
      throw err;
    }
    await writeRegistry(next);
    console.log(`[registry] registry.json upgraded to version ${REGISTRY_SCHEMA_VERSION}, backup in ${backup}`);
  }
  sessions = next;
  await removeLeftovers().catch((err: unknown) => console.warn('[registry] registry_leftovers_failed: a cut-off write\'s file stays', err));
}

/**
 * The session's own `turns` mirror its active conversation's (registry/index.ts
 * updateConversation sets the one to the other), and the file holds both.
 * Parsed, they are two copies of the same turns: the second goes, the
 * mirror pointing at the conversation's array as it does once a change has
 * run (2026-12-13: 18 of the 41 MB the dev registry held parsed).
 */
export function shareActiveTurns(session: ManagedSession): ManagedSession {
  const active = session.conversations?.find((conversation) => conversation.id === session.activeConversationId);
  if (!active || active.turns === session.turns || active.turns.length !== session.turns.length) return session;
  if (!isDeepStrictEqual(active.turns, session.turns)) return session;
  session.turns = active.turns;
  return session;
}

/**
 * Writes the registry the way JSON.stringify(records, null, 2) would, one
 * record at a time to a temporary file that then replaces it (a crash
 * leaves the previous file whole). Every change rewrites the file, tens of
 * MB on a host with long conversations (39 MB on dev, 2026-12-13): built
 * whole, each write held that as one string and again as its bytes, and
 * several writes a minute kept the heap grown to hold them.
 */
// A list of turns is replaced, never changed, once stored (registry/index.ts): its
// text in the file is made once, at each depth it sits at, and kept as bytes
// outside the JS heap until the list goes. A write then makes only the
// rest of each record: every change made all of them, turns and all, 39 MB
// on dev several times a minute (2026-12-13: 330 MB a minute allocated).
const turnsWritten = new WeakMap<readonly unknown[], Map<string, Buffer>>();
// Stands for a list of turns in a record's text while it is made; the
// random part keeps any text a record holds from being taken for it.
const TURNS_MARK = `\u0000turns-${randomUUID()}-`;
const TURNS_AT = new RegExp(`^( *)"turns": "${TURNS_MARK.replace('\u0000', '\\\\u0000')}(\\d+)"`, 'gm');

function turnsText(turns: readonly unknown[], indent: string): Buffer {
  let byIndent = turnsWritten.get(turns);
  if (!byIndent) turnsWritten.set(turns, byIndent = new Map());
  let text = byIndent.get(indent);
  if (!text) byIndent.set(indent, text = Buffer.from(JSON.stringify(turns, null, 2).replace(/\n/g, `\n${indent}`)));
  return text;
}

/**
 * The record as JSON.stringify(records, null, 2) writes it among the
 * others ("[\n  {…}\n]" less its brackets), in pieces: its lists of turns
 * as the bytes kept for them.
 */
export function recordPieces(session: ManagedSession): (string | Buffer)[] {
  const lists: unknown[][] = [];
  const element = JSON.stringify([encodeSession(session)], (key, value: unknown) => {
    if (key !== 'turns' || !Array.isArray(value) || value.length === 0) return value;
    lists.push(value);
    return `${TURNS_MARK}${lists.length - 1}`;
  }, 2).slice(2, -2);
  if (lists.length === 0) return [element];
  const pieces: (string | Buffer)[] = [];
  let from = 0;
  for (const found of element.matchAll(TURNS_AT)) {
    const indent = found[1]!;
    pieces.push(`${element.slice(from, found.index)}${indent}"turns": `, turnsText(lists[Number(found[2])]!, indent));
    from = found.index + found[0].length;
  }
  pieces.push(element.slice(from));
  return pieces;
}

async function writeRegistry(map: ReadonlyMap<string, ManagedSession>): Promise<void> {
  // Written in pieces (a record's turns are the bytes kept for them), then renamed over the old file.
  await writeFileAtomicWith(REGISTRY_PATH, async (handle) => {
    if (map.size === 0) {
      await handle.write('[]');
      return;
    }
    let first = true;
    for (const session of map.values()) {
      await handle.write(first ? '[\n' : ',\n');
      for (const piece of recordPieces(session)) await (typeof piece === 'string' ? handle.write(piece) : handle.write(piece));
      first = false;
    }
    await handle.write('\n]');
  });
}

export async function get(id: string): Promise<ManagedSession | undefined> {
  await ensureLoaded();
  return sessions.get(id);
}

export async function list(): Promise<ManagedSession[]> {
  await ensureLoaded();
  return [...sessions.values()];
}

/** What one change decided: its caller's result, and the records to write or drop. */
export type Change<R> = { result: R; write?: ManagedSession[]; remove?: string[] };

/**
 * Runs `decide` against the latest committed sessions, then writes what it
 * returned. Only after the write succeeds does memory change and each
 * written session get published; on failure the error reaches the caller
 * and nothing changed. `decide` must be synchronous and must not call back
 * into the registry (it would wait on itself).
 */
export async function transact<R>(decide: (current: ReadonlyMap<string, ManagedSession>) => Change<R>): Promise<R> {
  await ensureLoaded();
  waiting += 1;
  const run = changes.then(async () => {
    waiting -= 1;
    const { result, write = [], remove = [] } = decide(sessions);
    if (write.length === 0 && remove.length === 0) return result;
    const next = new Map(sessions);
    for (const session of write) next.set(session.id, session);
    for (const id of remove) next.delete(id);
    await writeRegistry(next);
    const before = sessions;
    sessions = next;
    // A record in the trash is gone as far as any listener is concerned —
    // the write that trashed it, and any late one (an in-flight transition
    // finishing after the delete), reads as a delete. The write that takes
    // it back out says so (`restored`), so a list that has seen it deleted
    // knows to take it back, where a plain update must not revive it.
    for (const session of write) {
      const previous = before.get(session.id);
      sessionStream.publish(session.id, isTrashed(session)
        ? { type: 'deleted', trashed: { endedBy: session.endedBy ?? null } }
        : { type: previous && isTrashed(previous) ? 'restored' : 'update', session });
    }
    for (const id of remove) sessionStream.publish(id, { type: 'deleted' });
    return result;
  });
  // One failed change must not wedge the later, unrelated ones.
  changes = run.catch(() => {});
  return run;
}

/** Resolves once no change is under way or waiting, those asked for meanwhile too. */
export async function settled(): Promise<void> {
  for (let last: Promise<unknown> | null = null; last !== changes;) {
    last = changes;
    await last;
  }
}

/**
 * The common case of transact: one session, whose next state `decide`
 * computes from its current one. Returning no `next` writes nothing.
 */
export function commit<R>(
  id: string,
  decide: (current: ManagedSession | undefined) => { next?: ManagedSession; result: R },
): Promise<R> {
  return transact((current) => {
    const { next, result } = decide(current.get(id));
    return next ? { result, write: [next] } : { result };
  });
}

/** Tests only: changes waiting behind one still running. */
export function __queuedChangesForTests(): number {
  return waiting;
}

export function __resetStoreForTests(): void {
  waiting = 0;
  sessions = new Map();
  loaded = false;
  loading = null;
  changes = Promise.resolve();
}
