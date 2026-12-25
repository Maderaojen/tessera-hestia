
/** An event a module adds to the session streams: its type, and the session it is about. */
export type IncludedStreamEvent = { type: string; sessionId: string };
/** One kind of them: the `include` name a client asks for it by, and how to hear them. */
export type IncludedStreamEvents = { include: string; observe(listener: (event: IncludedStreamEvent) => void): () => void };

// The events modules add to the session streams (HestiaModule.streamEvents):
// routes/events.ts asks here for the kinds a client named in `?include=`,
// and gets nothing for a kind no module adds (the module turned off or
// taken out). Kept apart from session-stream.ts: its events all carry a
// session, which notifications/index.ts and the session lists rely on.

const kinds = new Map<string, IncludedStreamEvents[]>();

/** Adds a module's kind of stream events, until the returned function is called. */
export function addStreamEvents(events: IncludedStreamEvents): () => void {
  const list = kinds.get(events.include) ?? [];
  list.push(events);
  kinds.set(events.include, list);
  return () => {
    const left = (kinds.get(events.include) ?? []).filter((other) => other !== events);
    if (left.length) kinds.set(events.include, left);
    else kinds.delete(events.include);
  };
}

/** Hears the events of every kind named in `include` that a module adds; returns the unsubscribe. */
export function observeIncluded(include: ReadonlySet<string>, listener: (event: IncludedStreamEvent) => void): () => void {
  const stops = [...include].flatMap((name) => (kinds.get(name) ?? []).map((events) => events.observe(listener)));
  return () => {
    for (const stop of stops) stop();
  };
}
