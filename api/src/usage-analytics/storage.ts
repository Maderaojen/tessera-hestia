import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { UsageEvent, ParserState } from './parsers.js';

export type Source = { id: string; accountId: string; label: string; provider: 'claude' | 'codex'; root: string };
export type Binding = { provider: 'claude' | 'codex'; sessionId: string; startedAt: string; endedAt: string | null; projectId: string; projectLabel: string; tmuxId: string; tmuxLabel: string; accountId: string | null };
export type StoredEvent = UsageEvent & { accountId: string; sourceId: string; projectId: string | null; projectLabel: string | null; tmuxId: string | null; tmuxLabel: string | null };
export type Cursor = { offset: number; size: number; mtime: number; inode: string; state: ParserState; prefixLength?: number; prefixHash?: string; warnings?: string[] };

export function openLedger(file: string) {
  if (file !== ':memory:') { mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); chmodSync(path.dirname(file), 0o700); }
  const db = new DatabaseSync(file);
  if (file !== ':memory:') chmodSync(file, 0o600);
  // WAL, not a rollback journal: a scan's reads take no journal file and a
  // write appends to one kept file instead of creating and deleting a
  // -journal each time (fseventsd saw ~1,400 journal touches a minute,
  // 2026-12-09). NORMAL is durable at checkpoints; a crash can lose only the
  // last commits, which the next scan replays from the logs.
  try { db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, account_id TEXT NOT NULL, provider TEXT NOT NULL, project_id TEXT, tmux_id TEXT, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_time ON events(timestamp);
    CREATE INDEX IF NOT EXISTS events_account ON events(account_id,timestamp);
    CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cursors (file TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS metadata (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bindings (id TEXT PRIMARY KEY, body TEXT NOT NULL);`); } catch (error) { db.close(); throw error; }
  db.prepare("INSERT OR IGNORE INTO metadata(id,body) VALUES('schemaVersion','1')").run();
  // What the ledger did to its file, for tests and the host's own
  // measurements: write transactions committed and statements run.
  const io = { writeTransactions: 0, statements: 0 };
  let inTransaction = false;
  let dirty = false;
  const wrote = () => { if (inTransaction) dirty = true; else io.writeTransactions++; };
  const get = (table: string, id: string): unknown => { io.statements++; const row = db.prepare(`SELECT body FROM ${table} WHERE ${table === 'cursors' ? 'file' : 'id'}=?`).get(id); return row ? JSON.parse(String(row.body)) : null; };
  const put = (table: string, id: string, body: unknown) => { io.statements++; wrote(); return db.prepare(`INSERT INTO ${table} (${table === 'cursors' ? 'file' : 'id'},body) VALUES (?,?) ON CONFLICT (${table === 'cursors' ? 'file' : 'id'}) DO UPDATE SET body=excluded.body`).run(id, JSON.stringify(body)); };
  return {
    io(): Readonly<typeof io> { return { ...io }; },
    close() { db.close(); },
    transaction(work: () => void) {
      if (inTransaction) { work(); return; }
      // Deferred: a transaction that ends up writing nothing never takes the
      // write lock or touches the WAL.
      db.exec('BEGIN'); inTransaction = true; dirty = false;
      try { work(); db.exec('COMMIT'); if (dirty) io.writeTransactions++; } catch (error) { db.exec('ROLLBACK'); throw error; } finally { inTransaction = false; }
    },
    sources(): Source[] { io.statements++; return db.prepare('SELECT body FROM sources').all().map((r) => JSON.parse(String(r.body)) as Source); },
    saveSource(source: Source) { put('sources', source.id, source); },
    cursor(file: string): Cursor | null { return get('cursors', file) as Cursor | null; },
    /** Every file's cursor in one read: a scan looks each file up here, not with a query per file. */
    cursors(): Map<string, Cursor> { io.statements++; return new Map(db.prepare('SELECT file, body FROM cursors').all().map((r) => [String(r.file), JSON.parse(String(r.body)) as Cursor])); },
    saveCursor(file: string, cursor: Cursor) { put('cursors', file, cursor); },
    metadata<T>(id: string): T | null { return get('metadata', id) as T | null; },
    saveMetadata(id: string, data: unknown) { put('metadata', id, data); },
    bindings(): Binding[] { io.statements++; return db.prepare('SELECT body FROM bindings').all().map((r) => JSON.parse(String(r.body)) as Binding); },
    saveBindings(bindings: Binding[]) {
      // Only the ones that are new or changed: a scan reads the same
      // bindings every minute and most never change.
      const stored = new Set(db.prepare('SELECT body FROM bindings').all().map((r) => String(r.body))); io.statements++;
      for (const binding of bindings) if (!stored.has(JSON.stringify(binding))) put('bindings', JSON.stringify([binding.provider, binding.sessionId, binding.tmuxId, binding.startedAt]), binding); },
    upsert(event: StoredEvent) {
      const before = get('events', event.id) as StoredEvent | null;
      const known = (value: string | null | undefined): value is string => Boolean(value && value !== 'unknown');
      const pricingFields = ['model', 'serviceTier', 'inferenceGeo'] as const;
      if (before && pricingFields.some((field) => known(before[field]) && known(event[field]) && before[field] !== event[field])) return 'conflicting_usage_snapshot';
      const isMonotonic = !before || ['input', 'output', 'cached', 'cacheWrite', 'reasoning'].every((field) => event[field as 'input'] >= before[field as 'input']);
      const counters = isMonotonic ? event : before!;
      // A copied reply can improve counters without proving the original
      // account/session has the copying source's project or tmux binding.
      const attribution = before && (before.accountId !== event.accountId || before.sessionId !== event.sessionId) ? before : event;
      const merged = before ? { ...counters, sessionId: before.sessionId, timestamp: before.timestamp < event.timestamp ? before.timestamp : event.timestamp,
        input: counters.input, cached: counters.cached, cacheWrite: counters.cacheWrite, output: counters.output, reasoning: counters.reasoning, cacheWrite1h: counters.cacheWrite1h,
        accountId: before.accountId, sourceId: before.sourceId, projectId: before.projectId ?? attribution.projectId, projectLabel: before.projectLabel ?? attribution.projectLabel, tmuxId: before.tmuxId ?? attribution.tmuxId, tmuxLabel: before.tmuxLabel ?? attribution.tmuxLabel } : event;
      // Missing metadata in a streamed/replayed snapshot cannot erase a
      // known price dimension. Only unknown-to-known enrichment is safe.
      if (before) for (const field of pricingFields) {
        const oldValue = before[field], newValue = event[field];
        if (known(oldValue)) merged[field] = oldValue;
        else if (known(newValue)) merged[field] = newValue;
      }
      io.statements++; wrote();
      db.prepare('INSERT INTO events (id,timestamp,account_id,provider,project_id,tmux_id,body) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET timestamp=excluded.timestamp,project_id=excluded.project_id,tmux_id=excluded.tmux_id,body=excluded.body')
        .run(merged.id, merged.timestamp, merged.accountId, merged.provider, merged.projectId, merged.tmuxId, JSON.stringify(merged));
      return before && before.accountId !== event.accountId ? 'conflicting_usage_source' : !isMonotonic ? 'conflicting_usage_snapshot' : null;
    },
    eventsBetween(from: string, to: string): StoredEvent[] { return db.prepare('SELECT body FROM events WHERE timestamp>=? AND timestamp<? ORDER BY timestamp,id').all(from,to).map((r) => JSON.parse(String(r.body)) as StoredEvent); },
    allEvents(): StoredEvent[] { return db.prepare('SELECT body FROM events ORDER BY timestamp,id').all().map((r) => JSON.parse(String(r.body)) as StoredEvent); },
  };
}
