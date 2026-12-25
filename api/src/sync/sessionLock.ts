type Lock = <T>(sessionId: string, run: () => Promise<T>) => Promise<T>;

function lockPerSession(): Lock {
  const held = new Map<string, Promise<void>>();
  return (sessionId, run) => {
    const previous = held.get(sessionId) ?? Promise.resolve();
    const result = previous.then(run);
    const settled = result.then(() => undefined, () => undefined);
    held.set(sessionId, settled);
    void settled.then(() => {
      if (held.get(sessionId) === settled) held.delete(sessionId);
    });
    return result;
  };
}

// One session's turn is read and written by one thing at a time: the tick's
// poll (polling/index.ts), a transcript change (its importWrittenTurns) and the
// import after a stop (stopImport.ts) all diff the transcript against the
// stored turns and append what is new, so two at once would store the same
// turn twice.
export const withSessionLock = lockPerSession();

// One session's CLI is typed into, or asked to leave, by one thing at a
// time: a message is checked, typed and recorded as one step, and a switch
// (services/transitions.ts) is claimed and the exit typed as one. Between
// the two steps of either, a message went into a CLI already told to leave
// and was never answered (2026-12-25). Not re-entrant: nothing that takes it
// calls another that does. Taken inside withSessionLock (the poll types a
// waiting message), never around it.
export const withCliInput = lockPerSession();
