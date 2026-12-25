import { randomBytes } from 'node:crypto';
import { STREAM_TICKET_TTL_MS } from '../config.js';
import { digest } from './digest.js';
import type { Account } from './types.js';

// EventSource can't send headers, so a bearer-token frontend can't
// authenticate a stream the normal way — and the long-lived token must
// never go in a URL (URLs end up in proxy logs, browser history, Referer).
// Instead it trades its token for a ticket: opaque, good for one stream
// opening only, and only for STREAM_TICKET_TTL_MS. A ticket that leaks
// from a log is already spent or expired by the time anyone reads it.
//
// The streams open under each login are kept here too, so they close with it
// (endStreamsOf). Who a request is, and whether its login still holds, is
// index.ts's to say (issueStreamTicket, authenticateStreamRequest).
export type StreamIdentity = { account: Account; session: string; localTool: boolean };
const streamTickets = new Map<string, StreamIdentity & { expiresAt: number }>();
const streamRequests = new WeakMap<object, StreamIdentity>();
const streamClosers = new Map<string, Set<() => void>>();

/** A ticket for `identity`, good for one stream opening. */
export function ticketFor(identity: StreamIdentity): string {
  const now = Date.now();
  for (const [key, entry] of streamTickets) if (entry.expiresAt <= now) streamTickets.delete(key);
  const ticket = randomBytes(32).toString('hex');
  streamTickets.set(digest(ticket), { ...identity, expiresAt: now + STREAM_TICKET_TTL_MS });
  return ticket;
}

/** Who the ticket was made for, or null once it expired; spent either way. */
export function spendTicket(ticket: string): StreamIdentity | null {
  const key = digest(ticket);
  const entry = streamTickets.get(key);
  streamTickets.delete(key);
  return entry && entry.expiresAt > Date.now() ? entry : null;
}

/** Who the ticket was made for, looked at and not spent, even once expired. */
export function ticketIdentity(ticket: string): StreamIdentity | null {
  return streamTickets.get(digest(ticket)) ?? null;
}

// Capture the parent identity when consuming a ticket. The one-use ticket
// itself no longer exists by the time the route opens its response.
export function rememberStream(req: object, identity: StreamIdentity): void {
  streamRequests.set(req, identity);
}

export function openedStream(req: object): StreamIdentity | null {
  return streamRequests.get(req) ?? null;
}

/** Calls `close` when the login ends; returns the way to stop. */
export function closeWithLogin(session: string, close: () => void): () => void {
  const closers = streamClosers.get(session) ?? new Set<() => void>();
  closers.add(close);
  streamClosers.set(session, closers);
  return () => {
    closers.delete(close);
    if (!closers.size) streamClosers.delete(session);
  };
}

/** A login (its digest) ended: its unspent tickets stop working and its open streams close. */
export function endStreamsOf(session: string): void {
  for (const [ticket, entry] of streamTickets) if (entry.session === session) streamTickets.delete(ticket);
  for (const close of [...(streamClosers.get(session) ?? [])]) close();
  streamClosers.delete(session);
}
