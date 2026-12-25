import { z } from 'zod';
import {
  PUSH_LEGACY_APP_FETCHES, PUSH_REMINDER_VERSION, type RelayReminderBody, type RelaySendBody, type RelaySubscription,
} from '../contract/push.js';
import { defineTransport, type PushTransport } from './transport.js';

// The iOS/Android app: it can't take Web Push, so it subscribes through a
// push relay: an https endpoint and an
// opaque credential, posted back with each message. This backend knows no
// relay of its own; the app says where it is. Stored under `relay`,
// identified by the credential (the relay seals the same device token to
// the same credential, so subscribing again doesn't pile up).
//
// Reminders (contract/push.ts PushContentMode): sent as a reminder body
// only to an app that said it shows them (`reminders`, the version), and
// only through a relay that takes them. An older relay answers 400 to one;
// then the same send goes again as a plain message, and that relay gets
// plain messages for RELAY_RETRY_REMINDERS_MS before it's tried again.
// An app that fetches the notice in the background itself (`appFetches`)
// gets its reminders marked so.

/**
 * The relay subscription as stored: `reminders`, the reminder version the
 * app shows (absent: an older app); `appFetches`, whether it fetches the
 * notice in the background (contract RelaySubscribeRequest).
 */
export type RelayTarget = RelaySubscription & { reminders?: number; appFetches?: boolean };

// What an app's `reminders` and `appFetches` mean, the legacy alias read
// (contract PUSH_LEGACY_APP_FETCHES: `reminders: 2` alone was "version 1,
// fetching"), in a request or an entry stored before the two were apart.
function capabilities(reminders: unknown, appFetches: unknown): Pick<RelayTarget, 'reminders' | 'appFetches'> {
  if (typeof reminders !== 'number') return appFetches === true ? { appFetches: true } : {};
  if (appFetches === undefined && reminders === PUSH_LEGACY_APP_FETCHES) return { reminders: PUSH_REMINDER_VERSION, appFetches: true };
  return { reminders, ...(appFetches === true ? { appFetches: true } : {}) };
}

// A relay that doesn't answer in this long counts as a failed send, not a
// dead subscription.
const RELAY_TIMEOUT_MS = 10_000;
const RELAY_RETRY_REMINDERS_MS = 60 * 60_000;

// Relay endpoints that answered 400 to a reminder, until when.
const withoutReminders = new Map<string, number>();

export const relayIdentity = (credential: string): string => `relay:${credential}`;

async function post(endpoint: string, body: RelaySendBody | RelayReminderBody): Promise<Response> {
  return fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
  });
}

const transport: PushTransport<RelayTarget> = {
  id: 'relay',
  readsContent: true,
  // contract/meta.ts native_push, push_reminders.
  subscribeRequest: z.object({
    relay: z.object({
      // Only https: this backend posts every notification there.
      endpoint: z.string().url().refine((url) => url.startsWith('https://'), 'relay endpoint must be https'),
      credential: z.string().min(1).max(2048),
    }),
    // The reminder version the app shows (capability push_reminders).
    reminders: z.number().int().min(1).max(1000).optional(),
    // It fetches notices in the background (capability push_notice_keys).
    appFetches: z.boolean().optional(),
    // It answers notices from the notification (capability push_notice_actions).
    appActs: z.boolean().optional(),
  }).transform(({ relay, reminders, appFetches, appActs }) => {
    const shown = capabilities(reminders, appFetches);
    const fetchesNotices = shown.appFetches === true;
    return { target: { endpoint: relay.endpoint, credential: relay.credential, ...shown }, fetchesNotices, actsOnNotices: fetchesNotices && appActs === true };
  }),
  referenceRequest: z.object({ credential: z.string().min(1) }).transform(({ credential }) => relayIdentity(credential)),
  target(entry) {
    const relay = entry.relay as Partial<RelayTarget> | undefined;
    if (!relay || typeof relay.endpoint !== 'string' || typeof relay.credential !== 'string') return null;
    return { endpoint: relay.endpoint, credential: relay.credential, ...capabilities(relay.reminders, relay.appFetches) };
  },
  // `appFetches` always beside `reminders`, so a later version 2 is never
  // read back as the legacy alias.
  stored: (relay) => ({
    relay: {
      endpoint: relay.endpoint,
      credential: relay.credential,
      ...(relay.reminders ? { reminders: relay.reminders, appFetches: relay.appFetches === true } : relay.appFetches ? { appFetches: true } : {}),
    },
  }),
  identity: (relay) => relayIdentity(relay.credential),
  where: (relay) => new URL(relay.endpoint).host,
  async send(relay, { message, reminder }, now = Date.now()) {
    const relayTakes = (withoutReminders.get(relay.endpoint) ?? 0) <= now;
    if (reminder && relay.reminders && relay.reminders >= reminder.v && relayTakes) {
      const response = await post(relay.endpoint, { credential: relay.credential, reminder: relay.appFetches ? { ...reminder, appFetches: true } : reminder });
      if (response.ok) return;
      if (response.status !== 400) throw Object.assign(new Error(`relay answered ${response.status}`), { statusCode: response.status });
      withoutReminders.set(relay.endpoint, now + RELAY_RETRY_REMINDERS_MS);
    }
    const response = await post(relay.endpoint, { credential: relay.credential, message });
    if (!response.ok) throw Object.assign(new Error(`relay answered ${response.status}`), { statusCode: response.status });
  },
  reset() {
    withoutReminders.clear();
  },
};

export const relayTransport = defineTransport(transport);
