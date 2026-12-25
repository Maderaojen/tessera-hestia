// A live stream, apart from how it reaches the client: its producer (what
// the session list, a session, a pane, the ledger send) writes to a sink,
// which is either the stream's own SSE response (streams/sse.ts
// streamRoute, GET /sessions/:id/events and the others) or one stream on a
// connection that carries them all (mux.ts, capability stream_mux). Types
// only: optional modules declare theirs with them (ModuleRoute.liveStreams).

/** Where one stream's events go. */
export type StreamSink = {
  /** One event, as its own GET sends it. Nothing once the stream is closed. */
  send(data: unknown): void;
  /** The stream is over (its session was deleted): the client reconnects as when a connection drops. */
  end(): void;
  /** Called once when the stream stops — the client left, unsubscribed, the login ended, or end(). */
  onClose(listener: () => void): void;
};

/** What a stream was asked for: its path's parameters and its query, as Express parses them. */
export type StreamRequest = { params: Record<string, string>; query: Record<string, unknown> };

/** A stream refused before it opens, with what its GET answers (a 404 for a session that doesn't exist). */
export type StreamRefusal = { status: number; code: string; message: string };

/**
 * Opens one stream: checks what it was asked for, and either returns a
 * refusal or calls `open` (once) and writes to the sink until it closes.
 */
export type StreamProducer = (req: StreamRequest, open: () => StreamSink) => void | StreamRefusal | Promise<void | StreamRefusal>;
