import { writeFileAtomic } from '@maderaojen/json-file-store';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  HOST_FILE_UNLOCK_LIMITS, HOST_FILE_UNLOCK_MINUTE_CHOICES, HOST_FILE_UNLOCK_MINUTES_DEFAULT,
  type HostFileUnlockEvent, type HostFileUnlockKeyKind, type HostFileUnlockMethod, type HostFileUnlockMinutes, type HostFileUnlockRecord,
} from '../../../contract/hostFileUnlock.js';

// What the unlock keeps on disk (§5),
// both in the state folder (the always-blocked tier: never read through
// host-files): the keys set up and how long a grant lasts
// (host-files-unlock.json), and the record of every unlock
// (host-files-unlock-log.json, the newest HOST_FILE_UNLOCK_LIMITS.logEntries).
// A file that can't be read or isn't its shape is logged and read as
// empty: no keys means only the password unlocks, never more. Saves run
// one after another, each to its own temporary file renamed over.

export const UNLOCK_FILE = 'host-files-unlock.json';
export const UNLOCK_LOG_FILE = 'host-files-unlock-log.json';

export type StoredKey = {
  id: string;
  kind: HostFileUnlockKeyKind;
  name: string;
  /** SPKI DER, base64url. */
  publicKey: string;
  /** COSE id: -7 for device keys. */
  algorithm: number;
  createdAt: string;
  lastUsedAt: string | null;
  /** The login (its digest) that set it up. */
  createdBy: string;
  /** Passkeys: */
  credentialId?: string;
  rpId?: string;
  origin?: string;
  signCount?: number;
};

type UnlockFile = { v: 1; minutes: HostFileUnlockMinutes; keys: StoredKey[] };

function isKey(value: unknown): value is StoredKey {
  const key = value as StoredKey;
  return !!key && typeof key === 'object' && typeof key.id === 'string' && (key.kind === 'passkey' || key.kind === 'device')
    && typeof key.name === 'string' && typeof key.publicKey === 'string' && typeof key.algorithm === 'number'
    && typeof key.createdAt === 'string' && typeof key.createdBy === 'string'
    && (key.kind === 'device' || (typeof key.credentialId === 'string' && typeof key.rpId === 'string' && typeof key.origin === 'string' && typeof key.signCount === 'number'));
}

function decode(text: string): UnlockFile | null {
  try {
    const value = JSON.parse(text) as Partial<UnlockFile>;
    if (value?.v !== 1 || !Array.isArray(value.keys)) return null;
    const minutes = (HOST_FILE_UNLOCK_MINUTE_CHOICES as readonly number[]).includes(value.minutes as number) ? value.minutes! : HOST_FILE_UNLOCK_MINUTES_DEFAULT;
    return { v: 1, minutes, keys: value.keys.filter(isKey) };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is HostFileUnlockRecord {
  const record = value as HostFileUnlockRecord;
  return !!record && typeof record === 'object' && typeof record.at === 'string' && typeof record.event === 'string';
}

async function readText(file: string, log: (line: string) => void, what: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log(`[host-files] host_files.${what}_unreadable code=${(error as NodeJS.ErrnoException).code ?? 'error'}`);
    return null;
  }
}

async function writeJson(stateDir: string, file: string, value: unknown): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFileAtomic(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

export type UnlockStore = {
  minutes(): Promise<HostFileUnlockMinutes>;
  setMinutes(minutes: HostFileUnlockMinutes): Promise<HostFileUnlockMinutes>;
  keys(): Promise<StoredKey[]>;
  addKey(key: StoredKey): Promise<void>;
  /** Changes one key (its last use, a passkey's count); false when it is gone. */
  updateKey(id: string, change: Partial<Pick<StoredKey, 'lastUsedAt' | 'signCount'>>): Promise<boolean>;
  removeKey(id: string): Promise<StoredKey | null>;
  record(event: HostFileUnlockEvent, details: { path?: string | null; method?: HostFileUnlockMethod | null; device?: string | null }): Promise<void>;
  /** Newest first. */
  recent(): Promise<HostFileUnlockRecord[]>;
};

export function createUnlockStore(stateDir: string, options: { now?: () => number; log?: (line: string) => void } = {}): UnlockStore {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.error(line));
  const file = path.join(stateDir, UNLOCK_FILE);
  const logFile = path.join(stateDir, UNLOCK_LOG_FILE);
  let state: UnlockFile | null = null;
  let records: HostFileUnlockRecord[] | null = null;
  let saving: Promise<unknown> = Promise.resolve();
  // One after another, each on the state the one before left.
  function queue<T>(work: () => Promise<T>): Promise<T> {
    const done = saving.then(work);
    saving = done.catch(() => {});
    return done;
  }
  async function load(): Promise<UnlockFile> {
    if (state) return state;
    const text = await readText(file, log, 'unlock');
    const decoded = text === null ? null : decode(text);
    if (text !== null && !decoded) log('[host-files] host_files.unlock_unreadable code=invalid');
    state ??= decoded ?? { v: 1, minutes: HOST_FILE_UNLOCK_MINUTES_DEFAULT, keys: [] };
    return state;
  }
  async function loadRecords(): Promise<HostFileUnlockRecord[]> {
    if (records) return records;
    const text = await readText(logFile, log, 'unlock_log');
    let read: HostFileUnlockRecord[] = [];
    if (text !== null) {
      try {
        const value = JSON.parse(text) as { v?: number; records?: unknown[] };
        if (value?.v === 1 && Array.isArray(value.records)) read = value.records.filter(isRecord);
      } catch {
        log('[host-files] host_files.unlock_log_unreadable code=invalid');
      }
    }
    records ??= read;
    return records;
  }
  const save = (next: UnlockFile) => writeJson(stateDir, file, next).then(() => { state = next; });
  return {
    async minutes() {
      return (await load()).minutes;
    },
    setMinutes(minutes) {
      return queue(async () => {
        await save({ ...(await load()), minutes });
        return minutes;
      });
    },
    async keys() {
      return [...(await load()).keys];
    },
    addKey(key) {
      return queue(async () => {
        const current = await load();
        await save({ ...current, keys: [...current.keys, key] });
      });
    },
    updateKey(id, change) {
      return queue(async () => {
        const current = await load();
        if (!current.keys.some((key) => key.id === id)) return false;
        await save({ ...current, keys: current.keys.map((key) => (key.id === id ? { ...key, ...change } : key)) });
        return true;
      });
    },
    removeKey(id) {
      return queue(async () => {
        const current = await load();
        const removed = current.keys.find((key) => key.id === id) ?? null;
        if (removed) await save({ ...current, keys: current.keys.filter((key) => key.id !== id) });
        return removed;
      });
    },
    record(event, details) {
      return queue(async () => {
        const entry: HostFileUnlockRecord = {
          at: new Date(now()).toISOString(), event, path: details.path ?? null, method: details.method ?? null, device: details.device ?? null,
        };
        const next = [entry, ...(await loadRecords())].slice(0, HOST_FILE_UNLOCK_LIMITS.logEntries);
        records = next;
        try {
          await writeJson(stateDir, logFile, { v: 1, records: next });
        } catch (error) {
          // Kept in memory; the next record writes them all again.
          log(`[host-files] host_files.unlock_log_unwritable code=${(error as NodeJS.ErrnoException).code ?? 'error'}`);
        }
      });
    },
    async recent() {
      await saving;
      return [...(await loadRecords())];
    },
  };
}
