import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { REPORT_TOKEN_PREFIX, type ReportToken, type ReportTokenRequest } from '../contract/reportTokens.js';

// The report tokens given out, checked in memory (one taken back is refused
// at the next request) and written owner-only; the file has each token's
// SHA-256, never the token. The same shape as a host peer's
// (extensions/host-peers/store.ts): `hestia-report.<id>.<secret>`.

type Entry = ReportToken & { digest: string };
type FileShape = { v: 1; tokens: Entry[] };

const DAY_MS = 24 * 60 * 60_000;
export const reportTokensPath = (stateDir: string): string => path.join(stateDir, 'report-tokens.json');
const digestOf = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const publicOf = ({ digest: _digest, ...token }: Entry): ReportToken => token;

function isEntry(raw: unknown): raw is Entry {
  if (typeof raw !== 'object' || raw === null) return false;
  const { id, name, host, folder, createdAt, expiresAt, digest } = raw as Record<string, unknown>;
  return [id, name, host, folder].every((each) => typeof each === 'string') && Number.isFinite(createdAt) && Number.isFinite(expiresAt)
    && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest);
}

function decode(raw: unknown): FileShape {
  const tokens = (raw as { tokens?: unknown } | null)?.tokens;
  return { v: 1, tokens: Array.isArray(tokens) ? tokens.filter(isEntry) : [] };
}

export type ReportTokenStore = {
  /** Read once, before the first answer. */
  ready(): Promise<void>;
  list(): ReportToken[];
  /** A new token; it is in the answer only. */
  issue(request: ReportTokenRequest, now?: number): Promise<{ reportToken: ReportToken; token: string }>;
  /** What a token is, or null: never given out, malformed, taken back or expired. */
  verify(token: string, now?: number): ReportToken | null;
  /** Takes one back; false when there is none. */
  revoke(id: string): Promise<boolean>;
};

export function createReportTokenStore(file: string): ReportTokenStore {
  const disk = jsonFileStore<FileShape>({ path: file, empty: () => ({ v: 1, tokens: [] }), decode, mode: 0o600 });
  const tokens = new Map<string, Entry>();
  let loading: Promise<void> | null = null;
  const save = () => disk.save({ v: 1, tokens: [...tokens.values()] });
  return {
    ready() {
      loading ??= disk.load().then((saved) => { for (const entry of saved.tokens) tokens.set(entry.id, entry); });
      return loading;
    },
    list: () => [...tokens.values()].map(publicOf),
    async issue({ name, host, folder, days }, now = Date.now()) {
      const id = randomUUID();
      const secret = randomBytes(32).toString('base64url');
      const entry: Entry = { id, name, host, folder, createdAt: now, expiresAt: now + days * DAY_MS, digest: digestOf(secret) };
      tokens.set(id, entry);
      await save();
      return { reportToken: publicOf(entry), token: `${REPORT_TOKEN_PREFIX}${id}.${secret}` };
    },
    verify(token, now = Date.now()) {
      if (!token.startsWith(REPORT_TOKEN_PREFIX)) return null;
      const [id, secret, ...more] = token.slice(REPORT_TOKEN_PREFIX.length).split('.');
      const entry = id ? tokens.get(id) : undefined;
      if (!entry || !secret || more.length) return null;
      const same = timingSafeEqual(Buffer.from(digestOf(secret), 'hex'), Buffer.from(entry.digest, 'hex'));
      return same && now < entry.expiresAt ? publicOf(entry) : null;
    },
    async revoke(id) {
      if (!tokens.delete(id)) return false;
      await save();
      return true;
    },
  };
}
