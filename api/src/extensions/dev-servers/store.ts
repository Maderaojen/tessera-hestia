import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import type { DevServerExposure, DevServerPort, DevServerTier } from '../../contract/devServers.js';

// The host's dev-server records, in a file
// of their own (dev-servers.json under the state folder): taking the
// module out leaves nothing of it in the sessions' records. `version` is
// the file's format; a record this build can't read is dropped, a field it
// doesn't know is not kept.
//
// A record is what the dedicated dev-server session the user asked for
// (2026-11-11, 「要獨立工作階段，但是不能少了和來源工作階段的連結」) will
// carry: name, project, folder, command, ports, and its source session.
// Until that session kind exists (§7), tier 1 servers are recorded as they
// are first seen and adopted ones when taken in.

export type DevServerRecordSource = { sessionId: string; title: string; projectId: string | null; agent: string | null };

/**
 * Its share to the tailnet (§6.1): the serve mapping Hestia made — the
 * HTTPS port and the exact target — so stopping it removes that one and
 * nothing else of the host's serve config.
 */
export type DevServerRecordShare = { httpsPort: number; target: string; port: number; url: string; createdAt: string };

export type DevServerRecord = {
  id: string;
  tier: DevServerTier;
  /** The user's name; null: made from the program and folder. */
  name: string | null;
  projectId: string | null;
  cwd: string | null;
  program: string | null;
  command: string | null;
  ports: DevServerPort[];
  /** The process last seen, to know it again after a restart of the backend. */
  pid: number | null;
  startedAt: string | null;
  source: DevServerRecordSource | null;
  /** Its own dev-server session (§7); null until that session kind exists. */
  ownSessionId: string | null;
  /** Its share to the tailnet; absent in a file written before shares (read as null). */
  share: DevServerRecordShare | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type DevServersFile = { version: 1; records: DevServerRecord[] };

/** A tier-1 record nobody named, not seen for this long, is dropped. */
export const STALE_RECORD_MS = 7 * 24 * 60 * 60 * 1000;
/** How stale lastSeenAt may get before a look writes it again. */
export const SEEN_WRITE_MS = 60_000;

export const devServersPath = (stateDir: string): string => path.join(stateDir, 'dev-servers.json');

const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const EXPOSURES: readonly DevServerExposure[] = ['loopback', 'all', 'address'];

function decodePort(value: unknown): DevServerPort | null {
  const raw = value as Partial<DevServerPort> | null;
  if (!raw || typeof raw.port !== 'number' || typeof raw.address !== 'string') return null;
  return { port: raw.port, address: raw.address, exposure: EXPOSURES.includes(raw.exposure as DevServerExposure) ? raw.exposure! : 'address' };
}

const portNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 65536 ? value : null);

function decodeShare(value: unknown): DevServerRecordShare | null {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return null;
  const httpsPort = portNumber(raw.httpsPort);
  const port = portNumber(raw.port);
  const target = str(raw.target);
  const url = str(raw.url);
  const createdAt = str(raw.createdAt);
  return httpsPort && port && target && url && createdAt ? { httpsPort, port, target, url, createdAt } : null;
}

function decodeRecord(value: unknown): DevServerRecord | null {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return null;
  const id = str(raw.id);
  const tier = raw.tier === 'session' || raw.tier === 'adopted' ? raw.tier : null;
  const firstSeenAt = str(raw.firstSeenAt);
  const lastSeenAt = str(raw.lastSeenAt);
  if (!id || !tier || !firstSeenAt || !lastSeenAt) return null;
  const source = raw.source as Record<string, unknown> | null | undefined;
  return {
    id, tier, firstSeenAt, lastSeenAt,
    name: str(raw.name),
    projectId: str(raw.projectId),
    cwd: str(raw.cwd),
    program: str(raw.program),
    command: str(raw.command),
    ports: Array.isArray(raw.ports) ? raw.ports.map(decodePort).filter((port): port is DevServerPort => port !== null) : [],
    pid: typeof raw.pid === 'number' ? raw.pid : null,
    startedAt: str(raw.startedAt),
    ownSessionId: str(raw.ownSessionId),
    share: decodeShare(raw.share),
    source: source && str(source.sessionId)
      ? { sessionId: str(source.sessionId)!, title: str(source.title) ?? '', projectId: str(source.projectId), agent: str(source.agent) }
      : null,
  };
}

export function decodeFile(value: unknown): DevServersFile {
  const records = (value as { records?: unknown } | null)?.records;
  return { version: 1, records: Array.isArray(records) ? records.map(decodeRecord).filter((record): record is DevServerRecord => record !== null) : [] };
}

export function devServersStore(file: string): JsonFileStore<DevServersFile> {
  return jsonFileStore({ path: file, empty: () => ({ version: 1, records: [] }), decode: decodeFile });
}

/** A process as a look sees it, for matching to a record. */
export type LiveProcess = { pid: number; startedAt: string | null; cwd: string | null; program: string | null; ports: readonly DevServerPort[] };

/**
 * Whether a record is this process: the very process (same pid and start
 * time), or the same server started again — the same program in the same
 * folder on one of the same ports. `sessionId`: for a tier-1 listener, a
 * tier-1 record of another session isn't it.
 */
export function recordMatches(record: DevServerRecord, live: LiveProcess, sessionId: string | null = null): boolean {
  if (sessionId && record.tier === 'session' && record.source?.sessionId !== sessionId) return false;
  if (record.pid === live.pid && record.startedAt !== null && record.startedAt === live.startedAt) return true;
  if (record.program !== live.program) return false;
  if (record.cwd !== null && record.cwd !== live.cwd) return false;
  if (record.cwd === null && record.tier === 'session') return false;
  return record.ports.some((port) => live.ports.some((other) => other.port === port.port));
}

/** A new record for a process seen now. */
export function newRecord(tier: DevServerTier, live: LiveProcess & { command: string | null }, extra: { name?: string | null; projectId?: string | null; source?: DevServerRecordSource | null }, now: string): DevServerRecord {
  return {
    id: randomUUID(), tier, name: extra.name ?? null, projectId: extra.projectId ?? null, cwd: live.cwd, program: live.program, command: live.command,
    ports: [...live.ports], pid: live.pid, startedAt: live.startedAt, source: extra.source ?? null, ownSessionId: null, share: null, firstSeenAt: now, lastSeenAt: now,
  };
}

/**
 * Brings a record up to the process seen now; returns whether anything
 * worth writing changed (lastSeenAt only once it is SEEN_WRITE_MS old).
 */
export function refreshRecord(record: DevServerRecord, live: LiveProcess & { command: string | null }, now: string): boolean {
  let changed = false;
  const set = <K extends keyof DevServerRecord>(key: K, value: DevServerRecord[K]) => {
    if (JSON.stringify(record[key]) !== JSON.stringify(value)) { record[key] = value; changed = true; }
  };
  set('pid', live.pid);
  set('startedAt', live.startedAt);
  if (live.cwd) set('cwd', live.cwd);
  if (live.command) set('command', live.command);
  set('ports', [...live.ports]);
  if (Date.parse(now) - Date.parse(record.lastSeenAt) >= SEEN_WRITE_MS) { record.lastSeenAt = now; changed = true; }
  return changed;
}

/** Drops the tier-1 records nobody named, not shared and not seen for STALE_RECORD_MS; returns whether any went. */
export function pruneRecords(file: DevServersFile, running: ReadonlySet<string>, now: number): boolean {
  const before = file.records.length;
  file.records = file.records.filter((record) => record.tier !== 'session' || record.name !== null || record.share !== null || running.has(record.id) || now - Date.parse(record.lastSeenAt) < STALE_RECORD_MS);
  return file.records.length !== before;
}
