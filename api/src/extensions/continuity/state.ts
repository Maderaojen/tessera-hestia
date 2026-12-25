import type { JsonFileStore } from '@maderaojen/json-file-store';
import type {
  ContinuityDefaults, ContinuityEvent, ContinuityEventKind, ContinuityHandoff, ContinuityOverride, ContinuityPending, FailedHandoff, UnhandledLimitHit,
} from '../../contract/continuity.js';
import { DEFAULT_CONTINUITY } from './policy.js';

// What continuity keeps (continuity.json): the defaults and, per session,
// where its limit and its handoff stand.

const MAX_HISTORY = 20;

export type SessionState = {
  override: ContinuityOverride;
  // The last hit acted on, so the same one is never handled twice.
  lastHit: { conversationId: string; at: string } | null;
  pending: ContinuityPending | null;
  handoff: ContinuityHandoff | null;
  // The conversation whose low quota was already acted on (a handoff
  // started, or there was nobody to hand to): once per conversation.
  monitored: string | null;
  // A conversation whose handoff failed: its limit hits fall back to
  // waiting for the reset instead of trying again.
  noHandoffFor: string | null;
  // When carry-ons were sent, for the daily cap.
  resumedAt: string[];
  history: ContinuityEvent[];
  // The last handoff whose CLI never took over, for the user to start
  // again (ADR 0030); null once started again, dismissed or replaced.
  failedHandoff: FailedHandoff | null;
  // A limit hit nothing carries on from, offered in the conversation
  // (resumeLimitHit) while it still ends on it; null once acted on.
  unhandled: UnhandledLimitHit | null;
};

export type ContinuityState = {
  version: 1;
  defaults: ContinuityDefaults;
  sessions: Record<string, SessionState>;
  // Accounts over their limit as an older version kept them here; handed to
  // account-status (ports.recordAccountLimit) on the first scan.
  accounts: Record<string, { limitedUntil: string }>;
};

export function emptyContinuityState(): ContinuityState {
  return { version: 1, defaults: structuredClone(DEFAULT_CONTINUITY), sessions: {}, accounts: {} };
}

export function emptySession(): SessionState {
  return { override: {}, lastHit: null, pending: null, handoff: null, monitored: null, noHandoffFor: null, resumedAt: [], history: [], failedHandoff: null, unhandled: null };
}

/** Whatever is on disk, made the current shape; anything unreadable falls back to defaults. */
export function decodeContinuityState(raw: unknown): ContinuityState {
  const state = emptyContinuityState();
  if (!raw || typeof raw !== 'object') return state;
  const r = raw as Partial<ContinuityState>;
  state.defaults = { ...state.defaults, ...(r.defaults ?? {}) };
  state.accounts = r.accounts && typeof r.accounts === 'object' ? r.accounts : {};
  for (const [id, s] of Object.entries(r.sessions ?? {})) {
    state.sessions[id] = {
      ...emptySession(),
      ...s,
      // A handoff saved before these fields existed.
      handoff: s?.handoff ? Object.assign({ briefPath: s.handoff.briefFile, briefNote: null, interrupt: s.handoff.trigger === 'hard', interruptedAt: null, resent: 0 }, s.handoff) : null,
      override: s?.override ?? {},
      resumedAt: Array.isArray(s?.resumedAt) ? s.resumedAt : [],
      history: Array.isArray(s?.history) ? s.history : [],
      failedHandoff: s?.failedHandoff ?? null,
      unhandled: s?.unhandled ?? null,
    };
  }
  return state;
}

export type ContinuityStore = JsonFileStore<ContinuityState>;

/** The session's state, made empty when it has none yet. */
export function sessionOf(state: ContinuityState, sessionId: string): SessionState {
  state.sessions[sessionId] ??= emptySession();
  return state.sessions[sessionId];
}

/** One line of the session's history. */
export function record(session: SessionState, kind: ContinuityEventKind, detail: string | null, now: Date, handoffId?: string): void {
  session.history.push({ at: now.toISOString(), kind, detail, ...(handoffId ? { handoffId } : {}) });
  if (session.history.length > MAX_HISTORY) session.history.splice(0, session.history.length - MAX_HISTORY);
}
