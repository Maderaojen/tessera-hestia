import type { AnyPushTransport, StoredEntry, Subscribing } from './transport.js';
import { webPushTransport } from './webPush.js';
import { relayTransport } from './relay.js';

// Every way of delivering a notification this backend knows
// (./transport.ts). A stored subscription belongs to the first one that
// recognizes it; one none does (written by a newer backend, say) is kept
// but not sent to.
export const TRANSPORTS: readonly AnyPushTransport[] = [relayTransport, webPushTransport];

export type Resolved = { transport: AnyPushTransport; target: unknown };

export function resolve(entry: StoredEntry, transports: readonly AnyPushTransport[] = TRANSPORTS): Resolved | null {
  for (const transport of transports) {
    const target = transport.target(entry);
    if (target !== null) return { transport, target };
  }
  return null;
}

/** A subscribe request one of the transports took, with that transport. */
export type Subscription = Subscribing<unknown> & { transport: AnyPushTransport };

/**
 * The transport that takes a POST /push/subscriptions body and what it
 * makes of it; otherwise why none does (each one's complaint).
 */
export function parseSubscription(body: unknown, transports: readonly AnyPushTransport[] = TRANSPORTS): Subscription | { error: string } {
  const problems: string[] = [];
  for (const transport of transports) {
    const parsed = transport.subscribeRequest.safeParse(body);
    if (parsed.success) return { ...parsed.data, transport };
    problems.push(`${transport.id}: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'} ${issue.message}`).join('; ')}`);
  }
  return { error: `not a subscription any transport takes (${problems.join(' | ')})` };
}

/** The identity of the subscription a remove or preferences body names; null when it names none. */
export function parseReference(body: unknown, transports: readonly AnyPushTransport[] = TRANSPORTS): string | null {
  for (const transport of transports) {
    const parsed = transport.referenceRequest.safeParse(body);
    if (parsed.success) return parsed.data;
  }
  return null;
}
