import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { HOST_PEER_SCOPE, HOST_PEER_TOKEN_PREFIX, HOST_PEERS_ERROR_CODES, type HostPeerSource, type HostPeerSourceError } from '../../contract/hostPeers.js';

// The hosts this one reads (docs/specs/host-peers.md 第二層): each with the
// token the other gave out, kept in the state folder (owner-only, written
// whole through a temporary file). Unlike the tokens this host gives out
// (store.ts keeps their digests only), these have to be sent, so the file
// holds them; no answer of the API ever carries one.

type Entry = HostPeerSource & { token: string };
type FileShape = { v: 1; sources: Entry[] };

export const hostPeerSourcesPath = (stateDir: string): string => path.join(stateDir, 'host-peer-sources.json');

/** An install id as GET /meta gives it: what a copy's folder is named by, so nothing else gets through. */
export const INSTALL_ID = /^[0-9a-f-]{36}$/;

const CODES = new Set<string>(HOST_PEERS_ERROR_CODES);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function decode(raw: unknown): FileShape {
  const sources: Entry[] = [];
  const list = typeof raw === 'object' && raw !== null ? (raw as { sources?: unknown }).sources : null;
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const [id, label, url, installId, remoteName, remotePeerId, token] = [r.id, r.label, r.url, r.installId, r.remoteName, r.remotePeerId, r.token].map(str);
    const addedAt = num(r.addedAt);
    if (!id || !label || !url || !installId || !INSTALL_ID.test(installId) || !remoteName || !remotePeerId || !token || addedAt === null) continue;
    const error = r.lastError as Record<string, unknown> | null | undefined;
    const lastError: HostPeerSourceError | null = error && typeof error === 'object' && CODES.has(String(error.code)) && num(error.at) !== null
      ? { code: error.code as HostPeerSourceError['code'], at: num(error.at)! } : null;
    const scopes = Array.isArray(r.scopes) ? r.scopes.filter((scope): scope is string => typeof scope === 'string' && HOST_PEER_SCOPE.test(scope)) : [];
    sources.push({ id, label, url, installId, remoteName, remotePeerId, token, addedAt, ...(scopes.length ? { scopes } : {}), lastPulledAt: num(r.lastPulledAt), lastPulledFiles: num(r.lastPulledFiles), lastError });
  }
  return { v: 1, sources };
}

const publicOf = ({ token: _token, ...source }: Entry): HostPeerSource => source;

/** The id of a token on the host that gave it (`hestia-peer.<id>.<secret>`), or null. */
export function tokenPeerId(token: string): string | null {
  if (!token.startsWith(HOST_PEER_TOKEN_PREFIX)) return null;
  const rest = token.slice(HOST_PEER_TOKEN_PREFIX.length);
  const dot = rest.indexOf('.');
  return dot > 0 && dot < rest.length - 1 ? rest.slice(0, dot) : null;
}

export type SourceInput = { label: string; url: string; installId: string; remoteName: string; token: string; scopes: readonly string[] };

export type HostPeerSourceStore = {
  ready(): Promise<void>;
  list(): HostPeerSource[];
  /** With its token: only for reading the other host. */
  withToken(id: string): (HostPeerSource & { token: string }) | null;
  /** Adds one; the same install again is replaced (a new token, address and name), keeping its id and record. */
  add(input: SourceInput, now: number): Promise<HostPeerSource>;
  remove(id: string): Promise<boolean>;
  /** How its last read went; nothing when it was removed meanwhile. */
  record(id: string, outcome: { ok: true; at: number; files: number } | { ok: false; at: number; code: HostPeerSourceError['code'] }): Promise<void>;
};

export function createHostPeerSourceStore(file: string): HostPeerSourceStore {
  const disk = jsonFileStore<FileShape>({ path: file, empty: () => ({ v: 1, sources: [] }), decode, mode: 0o600 });
  const sources = new Map<string, Entry>();
  let loading: Promise<void> | null = null;
  // Writes one after another, each the whole list as it is then.
  let writing: Promise<void> = Promise.resolve();
  const save = () => (writing = writing.catch(() => {}).then(() => disk.save({ v: 1, sources: [...sources.values()] })));

  return {
    ready() {
      loading ??= disk.load().then((saved) => {
        for (const entry of saved.sources) sources.set(entry.id, entry);
      });
      return loading;
    },
    list: () => [...sources.values()].map(publicOf),
    withToken(id) {
      const entry = sources.get(id);
      return entry ? { ...entry } : null;
    },
    async add({ scopes, ...input }, now) {
      const remotePeerId = tokenPeerId(input.token);
      if (!remotePeerId) throw new Error('host peer source: not a host peer token');
      const same = [...sources.values()].find((entry) => entry.installId === input.installId);
      const entry: Entry = { ...(same ?? { id: randomUUID(), addedAt: now, lastPulledAt: null, lastPulledFiles: null }), ...input, remotePeerId, lastError: null };
      // The new token's shares, never the ones the token before it had.
      if (scopes.length) entry.scopes = [...scopes];
      else delete entry.scopes;
      sources.set(entry.id, entry);
      await save();
      return publicOf(entry);
    },
    async remove(id) {
      if (!sources.delete(id)) return false;
      await save();
      return true;
    },
    async record(id, outcome) {
      const entry = sources.get(id);
      if (!entry) return;
      sources.set(id, outcome.ok
        ? { ...entry, lastPulledAt: outcome.at, lastPulledFiles: outcome.files, lastError: null }
        : { ...entry, lastError: { code: outcome.code, at: outcome.at } });
      await save();
    },
  };
}
