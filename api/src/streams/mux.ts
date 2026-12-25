import { randomBytes } from 'node:crypto';
import { parse as parseQuery } from 'node:querystring';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requestLoginOf, streamLoginOf } from '../auth/index.js';
import type { ErrorCode } from '../contract/errors.js';
import { STREAM_MUX_EVENT_PREFIX, STREAM_MUX_ID, STREAM_MUX_MAX_STREAMS, type StreamMuxControl, type StreamMuxSubscribe } from '../contract/streams.js';
import { endpointsOn } from '../http/endpoints.js';
import { sendError } from '../http/errors.js';
import { openSseResponse } from '../streams/sse.js';
import type { StreamProducer, StreamSink } from './types.js';

// Every live stream of one client on one connection (capability
// stream_mux, contract/streams.ts). Over an SSH tunnel a browser keeps at
// most 6 HTTP/1.1 connections to the loopback port, and each stream held one
// for good: past 6, streams waited for each other (docs/plans/host-routes.md
// 「誰說了算」 第二步 5). Each stream is the same producer its own GET runs
// (streams/types.ts), writing here under its own SSE event name.

/** A live stream's path under /api (`:name` takes one segment) and its producer. */
export type LiveStream = { path: string; produce: StreamProducer };

/**
 * The stream a path (under /api, without its query) is, with its
 * parameters: the first that matches, so a literal path listed before a
 * parameterised one wins (`/sessions/events` before `/sessions/:id/events`).
 */
export function matchLiveStream(streams: readonly LiveStream[], path: string): { produce: StreamProducer; params: Record<string, string> } | null {
  const parts = path.split('/');
  for (const stream of streams) {
    const pattern = stream.path.split('/');
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < pattern.length && matched; i++) {
      const want = pattern[i]!;
      const got = parts[i]!;
      if (want.startsWith(':')) {
        let value: string;
        try { value = decodeURIComponent(got); } catch { value = ''; }
        if (!value) matched = false;
        else params[want.slice(1)] = value;
      } else if (want !== got) {
        matched = false;
      }
    }
    if (matched) return { produce: stream.produce, params };
  }
  return null;
}

// Past this much written and not yet taken by the client, the connection is
// cut: one stream the client can't keep up with would otherwise hold every
// other stream's events behind it. The client opens a new one, and every
// stream starts again from its snapshot.
const MUX_BUFFER_LIMIT_BYTES = 8 * 1024 * 1024;

type Subscription = { closed: boolean; listeners: (() => void)[]; close(): void };
type Connection = {
  login: string;
  streams: Map<string, Subscription>;
  write(frame: string): void;
  closed: boolean;
};

// Only in memory: a connection lives as long as its response.
const connections = new Map<string, Connection>();

// The contract's StreamMuxSubscribe, checked: a field added there fails to compile here.
const subscribeSchema = z.object({
  stream: z.string().regex(STREAM_MUX_ID),
  path: z.string().startsWith('/').max(4096),
}) satisfies z.ZodType<StreamMuxSubscribe>;

function control(event: StreamMuxControl): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function subscription(connection: Connection, id: string): { entry: Subscription; open: () => StreamSink } {
  const entry: Subscription = {
    closed: false,
    listeners: [],
    close() {
      if (entry.closed) return;
      entry.closed = true;
      if (connection.streams.get(id) === entry) connection.streams.delete(id);
      for (const listener of entry.listeners.splice(0)) listener();
    },
  };
  const sink: StreamSink = {
    send(data) {
      if (!entry.closed) connection.write(`event: ${STREAM_MUX_EVENT_PREFIX}${id}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      if (entry.closed) return;
      connection.write(control({ type: 'end', stream: id }));
      entry.close();
    },
    onClose(listener) {
      if (entry.closed) listener();
      else entry.listeners.push(listener);
    },
  };
  return { entry, open: () => sink };
}

export function streamsRouter(streams: () => readonly LiveStream[]): Router {
  const router = Router();
  const on = endpointsOn(router, '/streams');

  // Opened like any stream (a ticket, or the bearer token): requireAuth has
  // tied the request to its login (auth/index.ts authenticateStreamRequest).
  on('streams.open', (req: Request, res: Response) => {
    const login = streamLoginOf(req);
    if (!login) {
      sendError(res, 401, 'not_authenticated', 'not authenticated');
      return;
    }
    const write = openSseResponse(req, res);
    const id = randomBytes(16).toString('hex');
    const connection: Connection = {
      login,
      streams: new Map(),
      closed: false,
      write(frame) {
        if (connection.closed) return;
        write(frame);
        if (res.writableLength > MUX_BUFFER_LIMIT_BYTES) res.destroy();
      },
    };
    connections.set(id, connection);
    const close = () => {
      if (connection.closed) return;
      connection.closed = true;
      connections.delete(id);
      for (const entry of [...connection.streams.values()]) entry.close();
    };
    req.on('close', close);
    res.on('close', close);
    write(control({ type: 'ready', connection: id }));
  });

  on('streams.subscribe', async (req, res) => {
    const connection = connections.get(req.params.connection);
    // Another login's connection is no different from one that isn't there.
    if (!connection || connection.closed || connection.login !== requestLoginOf(req)) {
      sendError(res, 404, 'not_found', 'no such stream connection');
      return;
    }
    const body = subscribeSchema.safeParse(req.body);
    if (!body.success) {
      sendError(res, 400, 'invalid_request', 'stream and path are required');
      return;
    }
    const { stream: id, path } = body.data;
    const queryAt = path.indexOf('?');
    const pathname = queryAt < 0 ? path : path.slice(0, queryAt);
    const match = matchLiveStream(streams(), pathname);
    if (!match) {
      sendError(res, 404, 'not_found', 'not a live stream');
      return;
    }
    // The same id again replaces it (a client adding it once more after a hiccup).
    connection.streams.get(id)?.close();
    if (connection.streams.size >= STREAM_MUX_MAX_STREAMS) {
      sendError(res, 400, 'invalid_request', `at most ${STREAM_MUX_MAX_STREAMS} streams on one connection`);
      return;
    }
    // Listed before the producer runs: one removed (or a connection that
    // drops) while the producer is still looking things up is closed, and
    // the producer's sink is then closed from the start.
    const { entry, open } = subscription(connection, id);
    connection.streams.set(id, entry);
    const query = queryAt < 0 ? {} : { ...parseQuery(path.slice(queryAt + 1)) };
    let refusal;
    try {
      refusal = await match.produce({ params: match.params, query }, open);
    } catch (err) {
      entry.close();
      throw err;
    }
    if (refusal) {
      entry.close();
      sendError(res, refusal.status, refusal.code as ErrorCode, refusal.message);
      return;
    }
    res.status(204).end();
  });

  on('streams.unsubscribe', (req, res) => {
    const connection = connections.get(req.params.connection);
    if (connection && connection.login === requestLoginOf(req)) connection.streams.get(req.params.stream)?.close();
    res.status(204).end();
  });

  return router;
}

/**
 * The backend is stopping to start again (shutdown/index.ts): every open
 * connection is told so (StreamMuxControl `restarting`), before anything is
 * closed. Returns how many were told.
 */
export function announceRestart(): number {
  let told = 0;
  for (const connection of connections.values()) {
    if (connection.closed) continue;
    connection.write(control({ type: 'restarting' }));
    told += 1;
  }
  return told;
}

/** How many connections and streams are open now, for tests. */
export function __openStreamsForTests(): { connections: number; streams: number } {
  let streams = 0;
  for (const connection of connections.values()) streams += connection.streams.size;
  return { connections: connections.size, streams };
}
