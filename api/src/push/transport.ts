import type { z } from 'zod';
import type { PushMessage, PushReminder } from '../contract/push.js';

// One way of getting a notification to a device (docs/specs/native-push.md
// 「送通知的接口」). push/index.ts keeps the subscriptions and decides what to
// send and to whom; a transport knows the requests that subscribe and name
// its own subscriptions, how they are stored and how to deliver to one.
// routes/push.ts and push/index.ts never name a transport. Each is registered in
// ./transports.ts; adding one is a file here and a line there.

/** A subscription as push-subscriptions.json keeps it: the transport's own fields, plus push/index.ts's bookkeeping. */
export type StoredEntry = Record<string, unknown>;

/**
 * What one device is sent. Without a reminder, `message` is the full
 * notice. With one (contract/push.ts PushContentMode 'reminder'), the
 * transport sends the reminder where the device takes it, and otherwise
 * `message`, which then says only that something happened.
 */
export type Delivery = { message: PushMessage; reminder: PushReminder | null };

/**
 * A POST /push/subscriptions body this transport took: what it delivers
 * to, and whether the device fetches each notice in the background itself
 * (it is then handed a notice key: push/index.ts, contract RelaySubscribeResponse)
 * and answers notices from the notification (`actsOnNotices`, only with
 * fetchesNotices: it is handed an action key too).
 */
export type Subscribing<Target> = { target: Target; fetchesNotices: boolean; actsOnNotices?: boolean };

export type PushTransport<Target> = {
  /** For log lines and tests. */
  readonly id: string;
  /**
   * Whether a service on the way can read what is sent (the relay, FCM,
   * APNs: yes; Web Push is encrypted end to end: no). Only these follow
   * the content setting; the others always get the full notice.
   */
  readonly readsContent: boolean;
  /**
   * The POST /push/subscriptions body this transport takes (beside the
   * common `hostId`, which push/index.ts keeps): it fails on another transport's.
   */
  readonly subscribeRequest: z.ZodType<Subscribing<Target>>;
  /**
   * The fields POST /push/subscriptions/remove and /preferences name one
   * of its subscriptions by (a Web Push endpoint, a relay credential), as
   * that subscription's identity; it fails on another transport's.
   */
  readonly referenceRequest: z.ZodType<string>;
  /** This transport's target in a stored entry; null when the entry is another transport's. */
  target(entry: StoredEntry): Target | null;
  /** The fields a new subscription is stored with (push/index.ts adds its bookkeeping). */
  stored(target: Target): StoredEntry;
  /** What tells two subscriptions apart; the same target subscribing again replaces the old entry. */
  identity(target: Target): string;
  /** Where deliveries go, for log lines: a host name, never a credential. */
  where(target: Target): string;
  /**
   * Delivers one notification. Throws on failure, with the HTTP status as
   * `statusCode` when there was one: 404 and 410 mean the subscription is
   * gone for good and is forgotten; anything else is retried next time.
   */
  send(target: Target, delivery: Delivery): Promise<void>;
  /** Drops what the transport keeps in memory (tests). */
  reset?(): void;
};

/** A transport with its target type forgotten, so different ones sit in one list. */
export type AnyPushTransport = PushTransport<unknown>;

export function defineTransport<Target>(transport: PushTransport<Target>): AnyPushTransport {
  return transport as unknown as AnyPushTransport;
}
