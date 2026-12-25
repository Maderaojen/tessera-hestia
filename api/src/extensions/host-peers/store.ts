import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { HOST_PEER_SCOPE, HOST_PEER_TOKEN_PREFIX, type HostPeer } from '../../contract/hostPeers.js';

// The peer tokens given out: kept in memory,
// which is what every request is checked against — so a token taken back
// is refused at the very next request, with no cache to run out — and
// written to the state folder (owner-only) so they last a restart. The
// file keeps each token's SHA-256 only; the token itself is shown once,
// when given out.
//
// A token is `hestia-peer.<id>.<secret>`: the id finds the entry, the
// secret's digest is compared in constant time.

type Entry = HostPeer & { digest: string };
type FileShape = { v: 1; peers: Entry[] };

/** Where the tokens are kept, in the host's state folder. */
export const hostPeersPath = (stateDir: string): string => path.join(stateDir, 'host-peers.json');

const digestOf = (secret: string): string => createHash('sha256').update(secret).digest('hex');

function decode(raw: unknown): FileShape {
  const peers: Entry[] = [];
  const list = typeof raw === 'object' && raw !== null ? (raw as { peers?: unknown }).peers : null;
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue;
      const { id, label, createdAt, digest, scopes } = item as Record<string, unknown>;
      // An entry that isn't whole is left out: it could never match a token anyway.
      if (typeof id !== 'string' || typeof label !== 'string' || typeof createdAt !== 'number' || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) continue;
      // Absent (every token from before shares), or not whole: no scope.
      const given = Array.isArray(scopes) ? scopes.filter((scope): scope is string => typeof scope === 'string' && HOST_PEER_SCOPE.test(scope)) : [];
      peers.push({ id, label, createdAt, digest, ...(given.length ? { scopes: given } : {}) });
    }
  }
  return { v: 1, peers };
}

const publicOf = ({ id, label, createdAt, scopes }: Entry): HostPeer => ({ id, label, createdAt, ...(scopes ? { scopes } : {}) });

export type HostPeerStore = {
  /** Read once, before the first answer. */
  ready(): Promise<void>;
  list(): HostPeer[];
  /** A new token for a peer; the token is in the answer only. */
  issue(label: string, now?: number, scopes?: readonly string[]): Promise<{ peer: HostPeer; token: string }>;
  /** The peer a token is, or null: never given out, malformed, or taken back. */
  verify(token: string | null | undefined): HostPeer | null;
  /** Takes a token back: false when there is none. Refused from the next request on, written down before it returns. */
  revoke(id: string): Promise<boolean>;
};

export function createHostPeerStore(file: string): HostPeerStore {
  const disk = jsonFileStore<FileShape>({ path: file, empty: () => ({ v: 1, peers: [] }), decode, mode: 0o600 });
  const peers = new Map<string, Entry>();
  let loading: Promise<void> | null = null;
  const save = () => disk.save({ v: 1, peers: [...peers.values()] });

  return {
    ready() {
      loading ??= disk.load().then((saved) => {
        for (const entry of saved.peers) peers.set(entry.id, entry);
      });
      return loading;
    },
    list: () => [...peers.values()].map(publicOf),
    async issue(label, now = Date.now(), scopes = []) {
      const id = randomUUID();
      const secret = randomBytes(32).toString('base64url');
      const entry: Entry = { id, label, createdAt: now, digest: digestOf(secret), ...(scopes.length ? { scopes: [...new Set(scopes)] } : {}) };
      peers.set(id, entry);
      await save();
      return { peer: publicOf(entry), token: `${HOST_PEER_TOKEN_PREFIX}${id}.${secret}` };
    },
    verify(token) {
      if (!token?.startsWith(HOST_PEER_TOKEN_PREFIX)) return null;
      const rest = token.slice(HOST_PEER_TOKEN_PREFIX.length);
      const dot = rest.indexOf('.');
      if (dot <= 0) return null;
      const entry = peers.get(rest.slice(0, dot));
      if (!entry) return null;
      const given = Buffer.from(digestOf(rest.slice(dot + 1)), 'hex');
      return timingSafeEqual(given, Buffer.from(entry.digest, 'hex')) ? publicOf(entry) : null;
    },
    async revoke(id) {
      if (!peers.delete(id)) return false;
      await save();
      return true;
    },
  };
}
