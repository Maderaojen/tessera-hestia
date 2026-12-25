// Whether something holds a session's CLI for now — a carry-on waiting for
// its usage limit to reset, a handoff to another account under way — for
// features that watch a CLI and would otherwise read the wait as idleness
// (a delegate's idle check, a review waiting on the session that asked for
// it). The feature doing the holding registers here, from its own wiring
// (continuity); with none registered, nothing holds a session.

export type SessionHold = {
  // Something is carrying the session on: don't count its CLI as idle.
  busy: boolean;
  // When a wait for a usage limit's reset ends, while there is one.
  waitingUntil: string | null;
};

export type SessionHoldSource = (sessionId: string) => Promise<SessionHold | null>;

const sources: SessionHoldSource[] = [];

export function registerSessionHold(source: SessionHoldSource): () => void {
  sources.push(source);
  return () => {
    const index = sources.indexOf(source);
    if (index >= 0) sources.splice(index, 1);
  };
}

/** What holds the session, from every source; one source failing leaves the others. */
export async function sessionHold(sessionId: string): Promise<SessionHold> {
  const hold: SessionHold = { busy: false, waitingUntil: null };
  for (const source of sources) {
    try {
      const found = await source(sessionId);
      if (!found) continue;
      hold.busy ||= found.busy;
      hold.waitingUntil ??= found.waitingUntil;
    } catch (err) {
      console.warn(`[session-holds] reading what holds ${sessionId} failed`, err);
    }
  }
  return hold;
}
