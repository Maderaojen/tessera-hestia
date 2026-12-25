// Every live stream of one client on one connection (capability
// stream_mux; docs/plans/host-routes.md 「誰說了算」 第二步 5,
// docs/reference/api-contract-v1.md). Over an SSH tunnel the app talks plain
// HTTP/1.1 to a loopback port, where a browser keeps at most 6 connections
// per host:port and each EventSource holds one for good: a seventh stream
// waits for one of the six to end. One connection carries them all here.
//
// - GET /streams (a stream ticket or the bearer token, as any stream) opens
//   an event stream whose first event is StreamMuxControl `ready`, naming
//   the connection.
// - POST /streams/:connection { stream, path } adds one stream: `path` is
//   what the stream's own GET would be under /api, its query included
//   (`/sessions/s1/events?include=recap&shape=v1`). Answered 204 once it is
//   open, or with the error that GET would have been refused with (404
//   not_found for a session that doesn't exist, 410 session_dead…); 404
//   not_found too for a connection that isn't open, or isn't this login's,
//   or a path that isn't a live stream. The same `stream` again replaces it.
// - DELETE /streams/:connection/:stream stops one (204, also when it was
//   already gone).
//
// Each stream's events are its own GET's events, unchanged, under the SSE
// event name `stream:<stream>`; the connection's own events are unnamed
// (StreamMuxControl). A stream that its own GET would have ended (a deleted
// session) gets `end`. When the connection drops, every stream on it is
// gone: the client opens a new one and adds them again, and each starts
// with its snapshot as a reconnected stream does.
//
// `restarting` (unnamed, once): the backend is stopping to start again (a
// SIGTERM or SIGINT: an update's restart, docs/plans/host-routes.md
// 「主機在更新」), sent to every open connection before it closes them. The
// app reads the host not answering for a while after it as the host
// updating, not as its connection lost. A client that doesn't know it
// ignores it (it only acts on `ready` and `end`), so it needs no capability.

/** A stream's id within its connection, chosen by the client. */
export const STREAM_MUX_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The SSE event name a stream's events carry. */
export const STREAM_MUX_EVENT_PREFIX = 'stream:';
/** At most this many streams on one connection; more is 400 invalid_request. */
export const STREAM_MUX_MAX_STREAMS = 256;

export type StreamMuxControl =
  | { type: 'ready'; connection: string }
  | { type: 'end'; stream: string }
  | { type: 'restarting' };

export type StreamMuxSubscribe = { stream: string; path: string };
