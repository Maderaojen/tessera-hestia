import type { Request, RequestHandler, Response } from 'express';
import { streamAuthentication } from '../auth/index.js';
import { SSE_HEARTBEAT_MS } from '../config.js';
import type { ErrorCode } from '../contract/errors.js';
import { sendError } from '../http/errors.js';
import type { StreamProducer, StreamSink } from './types.js';

// Every SSE response open now: ended all at once when the backend stops
// (endEveryStream), as a stream never ends by itself and would hold the
// server open until its last client left.
const openResponses = new Set<Response>();

// Starts a Server-Sent Events response and keeps it alive with comment
// heartbeats until the client disconnects or its login ends. Returns the
// function that writes one raw SSE frame (`data: …\n\n`); it writes
// nothing once the response is over, and ends it once the login has.
export function openSseResponse(req: Request, res: Response): (frame: string) => void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    // Stops nginx-style proxies from buffering the stream into batches.
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const auth = streamAuthentication(req, () => res.end());
  const authorized = () => {
    if (res.writableEnded || res.destroyed) return false;
    if (auth.valid()) return true;
    res.end();
    return false;
  };
  const heartbeat = setInterval(() => { if (authorized()) res.write(': heartbeat\n\n'); }, SSE_HEARTBEAT_MS);
  openResponses.add(res);
  const dispose = () => { clearInterval(heartbeat); auth.dispose(); openResponses.delete(res); };
  res.on('close', dispose);
  req.on('close', dispose);
  return (frame) => { if (authorized()) res.write(frame); };
}

/**
 * Ends every SSE response open now (the backend stopping, shutdown/index.ts):
 * each client sees its stream drop and connects again, to the backend that
 * starts next. Returns how many were ended.
 */
export function endEveryStream(): number {
  const open = [...openResponses];
  openResponses.clear();
  for (const res of open) if (!res.writableEnded) res.end();
  return open.length;
}

// The same for a stream of unnamed events: returns the function that sends
// one `data:` event. Callers still listen for req 'close' to drop their own
// subscription (what an optional module's streams.open gives it).
export function openSse(req: Request, res: Response): (data: unknown) => void {
  const write = openSseResponse(req, res);
  return (data) => write(`data: ${JSON.stringify(data)}\n\n`);
}

// A stream's own response as its sink (streams/types.ts).
export function sseSink(req: Request, res: Response): StreamSink {
  const send = openSse(req, res);
  const listeners: (() => void)[] = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const listener of listeners.splice(0)) listener();
  };
  req.on('close', close);
  res.on('close', close);
  return {
    send: (data) => { if (!closed) send(data); },
    end: () => { res.end(); },
    onClose: (listener) => { if (closed) listener(); else listeners.push(listener); },
  };
}

// A stream's own GET (GET /sessions/:id/events and the others): its
// producer writing to the response, or the refusal it returns answered as
// an error. The same producer serves the stream on a shared connection
// (streams/mux.ts).
export function streamRoute(produce: StreamProducer): RequestHandler {
  return async (req, res) => {
    const refusal = await produce({ params: req.params as Record<string, string>, query: req.query }, () => sseSink(req, res));
    if (refusal && !res.headersSent) sendError(res, refusal.status, refusal.code as ErrorCode, refusal.message);
  };
}
