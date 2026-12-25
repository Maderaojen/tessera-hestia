import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';

// The naming state (session-naming.json in the host's state folder): whether sessions are
// named on their own, since when, and per session how far its name goes.
// The names themselves are the sessions' `autoTitle`, in the registry.

export type SessionNamingRecord = {
  // Its finished turns when it was last named.
  throughTurns: number;
  at: string;
  // Failed runs in a row, and when to try again after them.
  failures: number;
  retryAt: string | null;
};

export type NamingState = {
  version: 1;
  auto: boolean;
  // When naming was turned on (first started here): only sessions active
  // since are named on their own.
  enabledAt: string | null;
  sessions: Record<string, SessionNamingRecord>;
};

export const emptyNamingState = (): NamingState => ({ version: 1, auto: true, enabledAt: null, sessions: {} });

const isRecord = (value: unknown): value is SessionNamingRecord => {
  const r = value as Partial<SessionNamingRecord> | null;
  return !!r && typeof r.throughTurns === 'number' && typeof r.at === 'string' && typeof r.failures === 'number'
    && (r.retryAt === null || typeof r.retryAt === 'string');
};

export function decodeNamingState(raw: unknown): NamingState {
  const state = emptyNamingState();
  if (!raw || typeof raw !== 'object') return state;
  const r = raw as Record<string, unknown>;
  const sessions = r.sessions && typeof r.sessions === 'object' ? Object.entries(r.sessions as Record<string, unknown>).filter(([, value]) => isRecord(value)) : [];
  return {
    ...state,
    auto: r.auto !== false,
    enabledAt: typeof r.enabledAt === 'string' ? r.enabledAt : null,
    sessions: Object.fromEntries(sessions) as Record<string, SessionNamingRecord>,
  };
}

export function namingStore(file: string): JsonFileStore<NamingState> {
  return jsonFileStore({ path: file, empty: emptyNamingState, decode: decodeNamingState });
}
