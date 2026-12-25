import webpush from 'web-push';
import { z } from 'zod';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { VAPID_KEYS_PATH } from '../config.js';
import { defineTransport, type PushTransport } from './transport.js';

// Browsers (and the PWA): Web Push. The VAPID key pair is made on first use
// and kept in the state directory, readable by this user only; the public
// half is what browsers subscribe with (GET /api/push/key). Stored entries
// keep the shape they always had: the browser's subscription itself at the
// top level.

export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

// Push services need a contact for the sender; nothing is ever sent to it.
const VAPID_SUBJECT = 'mailto:hestia@localhost';

type VapidKeys = { publicKey: string; privateKey: string };

const keysFile = jsonFileStore<VapidKeys | null>({ path: VAPID_KEYS_PATH, empty: () => null, mode: 0o600 });
// Shared by concurrent first callers, so only one key pair is ever made.
let keysReady: Promise<VapidKeys> | null = null;

async function loadOrCreateKeys(): Promise<VapidKeys> {
  const stored = await keysFile.load();
  if (stored) return stored;
  const created = webpush.generateVAPIDKeys();
  await keysFile.save(created);
  return created;
}

function vapidKeys(): Promise<VapidKeys> {
  keysReady ??= loadOrCreateKeys().catch((err: unknown) => {
    keysReady = null; // a failed read or write is retried next time
    throw err;
  });
  return keysReady;
}

export async function publicKey(): Promise<string> {
  return (await vapidKeys()).publicKey;
}

export const webPushIdentity = (endpoint: string): string => endpoint;

const transport: PushTransport<PushSubscription> = {
  id: 'web-push',
  // The payload is encrypted for the browser (RFC 8291).
  readsContent: false,
  // The browser's PushSubscription.toJSON().
  subscribeRequest: z.object({
    endpoint: z.string().url(),
    keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
  }).transform(({ endpoint, keys }) => ({ target: { endpoint, keys }, fetchesNotices: false })),
  referenceRequest: z.object({ endpoint: z.string().min(1) }).transform(({ endpoint }) => webPushIdentity(endpoint)),
  target(entry) {
    const { endpoint, keys } = entry as Partial<PushSubscription>;
    return typeof endpoint === 'string' && keys ? { endpoint, keys } : null;
  },
  stored: (subscription) => ({ endpoint: subscription.endpoint, keys: subscription.keys }),
  identity: (subscription) => webPushIdentity(subscription.endpoint),
  where: (subscription) => new URL(subscription.endpoint).host,
  // web-push throws with statusCode itself.
  async send(subscription, { message }) {
    const vapid = await vapidKeys();
    await webpush.sendNotification(subscription, JSON.stringify(message), {
      vapidDetails: { subject: VAPID_SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      TTL: 60 * 60,
    });
  },
  reset() {
    keysFile.reset();
    keysReady = null;
  },
};

export const webPushTransport = defineTransport(transport);
