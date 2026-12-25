import { Router, type Response } from 'express';
import { z } from 'zod';
import * as push from '../push/index.js';
import { loginSessionIdForRequest, loginSource } from '../auth/index.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { noticeKeyGuard, type NoticeKeyGuard } from '../push/noticeKeyGuard.js';
import { answerNotice, type NoticeActionOutcome } from '../services/noticeActions.js';
import {
  NOTICE_ACTION_REQUEST_ID, NOTICE_ACTIONS, NOTICE_REPLY_MAX, PUSH_ACTION_KEY_HEADER, PUSH_FINISHED_MIN_MINUTES, PUSH_LEVELS, PUSH_NOTICE_KEY_HEADER,
  type PushFinishedMinMinutes, type PushNoticeActionResponse, type PushNoticeResponse, type PushPreferencesResponse, type RelaySubscribeResponse,
} from '../contract/push.js';
import type { ErrorCode } from '../contract/errors.js';

// Turning notifications on and off for a browser or the app (Settings →
// 通知). The app subscribes through a relay (push.ts), announced to clients
// as the native_push capability.
export const pushRouter = Router();

pushRouter.get('/key', async (_req, res) => {
  res.json({ publicKey: await push.publicKey() });
});

// The frontend's own id for this host (push.ts's StoredSubscription).
// Kept to URL-safe characters: it goes into every notification's link.
const hostIdSchema = z.object({ hostId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() });

// The rest of the body is a transport's (push/transport.ts subscribeRequest):
// a browser's Web Push subscription, the app's relay one.
pushRouter.post('/subscriptions', async (req, res) => {
  const host = parseRequest(res, hostIdSchema, req.body);
  if (!host) return;
  // The login it's made with: revoking it removes the subscription (push.ts forgetLoginSession).
  const result = await push.subscribe(req.body, { hostId: host.hostId, loginSession: loginSessionIdForRequest(req) });
  if ('invalid' in result) {
    sendError(res, 400, 'invalid_request', result.invalid);
    return;
  }
  // A device that fetches notices in the background gets its notice key,
  // and one that answers them from the notification its action key.
  if (result.noticeKey) {
    res.json({ noticeKey: result.noticeKey, ...(result.actionKey ? { actionKey: result.actionKey } : {}) } satisfies RelaySubscribeResponse);
    return;
  }
  res.status(204).end();
});

// Which subscription a body names (push.ts subscriptionRef: a browser's
// endpoint, the app's credential), or a 400 sent.
function refOf(body: unknown, res: Response): string | null {
  const ref = push.subscriptionRef(body);
  if (!ref) sendError(res, 400, 'invalid_request', 'name a subscription the way its transport does (endpoint, credential)');
  return ref;
}

pushRouter.post('/subscriptions/remove', async (req, res) => {
  const ref = refOf(req.body, res);
  if (!ref) return;
  await push.unsubscribe(ref);
  res.status(204).end();
});

// What a device wants to be told (contract/push.ts PushPreferences), read
// and changed by the endpoint or credential it subscribed with.
const preferencesSchema = z.object({
  level: z.enum(PUSH_LEVELS).optional(),
  finishedMinMinutes: z.number().refine(
    (minutes): minutes is PushFinishedMinMinutes => (PUSH_FINISHED_MIN_MINUTES as readonly number[]).includes(minutes),
    `one of ${PUSH_FINISHED_MIN_MINUTES.join(', ')}`,
  ).optional(),
}).strict();

const preferencesRequestSchema = z.object({ preferences: preferencesSchema.optional() });

pushRouter.post('/subscriptions/preferences', async (req, res) => {
  const parsed = parseRequest(res, preferencesRequestSchema, req.body);
  if (!parsed) return;
  const ref = refOf(req.body, res);
  if (!ref) return;
  const preferences = await push.preferences(ref, parsed.preferences ?? {});
  if (!preferences) {
    sendError(res, 404, 'push_subscription_not_found', 'no such push subscription');
    return;
  }
  res.json({ preferences } satisfies PushPreferencesResponse);
});

// A screen showing a session's chat, or none (push.ts notePresence).
const presenceSchema = z.object({
  viewerId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  sessionId: z.string().min(1).max(128).nullable(),
});

pushRouter.post('/presence', (req, res) => {
  const parsed = parseRequest(res, presenceSchema, req.body);
  if (!parsed) return;
  push.notePresence(parsed.viewerId, parsed.sessionId);
  res.status(204).end();
});

// What a reminder was about (contract/push.ts PushNoticeResponse), for the
// app woken by one; behind the login like every other route here.
pushRouter.get('/notices/:id', (req, res) => {
  const notice = push.getNotice(req.params.id);
  if (!notice) {
    sendError(res, 404, 'push_notice_not_found', 'no such notice, or it has lapsed');
    return;
  }
  res.json({ notice } satisfies PushNoticeResponse);
});

// Answering a notice from the notification (contract/push.ts
// PushNoticeActionRequest; services/noticeActions.ts): with the app's
// login here, or with the device's action key in front of the login
// (createPushNoticeKeyRouter below).
const noticeActionSchema = z.object({
  action: z.enum(NOTICE_ACTIONS),
  text: z.string().max(NOTICE_REPLY_MAX).optional(),
  requestId: z.string().regex(NOTICE_ACTION_REQUEST_ID),
}).strict();

const ACTION_REFUSALS: Record<Exclude<NoticeActionOutcome, 'done'>, [number, ErrorCode, string]> = {
  not_found: [404, 'push_notice_not_found', 'no such notice, or it has lapsed'],
  unavailable: [409, 'push_notice_action_unavailable', 'this notice can\'t be answered that way'],
  resolved: [409, 'push_notice_resolved', 'the CLI no longer waits on what this notice was about'],
  answered: [409, 'push_notice_answered', 'this notice was answered already'],
  unconfirmed: [409, 'push_notice_action_unconfirmed', 'the answer could not be confirmed on the CLI\'s screen; open the app'],
};

async function actOnNotice(id: string, body: unknown, res: Response): Promise<void> {
  const parsed = parseRequest(res, noticeActionSchema, body);
  if (!parsed) return;
  const outcome = await answerNotice(id, parsed);
  res.set('cache-control', 'no-store');
  if (outcome === 'done') {
    console.info(`[push] notice answered from a notification: ${parsed.action}`);
    res.json({ action: parsed.action, done: true } satisfies PushNoticeActionResponse);
    return;
  }
  const [status, code, message] = ACTION_REFUSALS[outcome];
  sendError(res, status, code, message);
}

pushRouter.post('/notices/:id/actions', async (req, res) => {
  await actOnNotice(req.params.id, req.body, res);
});

// The same notice read with a notice key instead of a login (contract/push.ts
// PUSH_NOTICE_KEY_HEADER): for the app's background code (iOS's
// Notification Service Extension, Android's messaging service), which never
// holds the login. Mounted before the login gate (server.ts), so it answers
// only a request that carries the header; any other goes on to the gate and
// pushRouter above. The key reads notices and nothing else, and is checked
// here, on the host; it's never logged. Before any login, so each source
// gets a few tries a minute, and a refused key is a counted log line
// (push/noticeKeyGuard.ts).
const noticeKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

// The guard's answer for a source past its limit: true when it was sent.
function overLimit(guard: NoticeKeyGuard, source: string, res: Response): boolean {
  const wait = guard.take(source);
  if (wait <= 0) return false;
  res.set('retry-after', String(wait));
  sendError(res, 429, 'rate_limited', 'too many notice requests from here; try again later', { retryAfter: String(wait) });
  return true;
}

export function createPushNoticeKeyRouter(guard = noticeKeyGuard()): Router {
  const router = Router();
  // Answering a notice with the device's action key (PUSH_ACTION_KEY_HEADER),
  // for the app's native code acting on a notification: the key answers
  // only notices its own device was sent, behind the same guard. Without
  // the header, on to the login gate and pushRouter's route.
  router.post('/notices/:id/actions', async (req, res, next) => {
    const header = req.get(PUSH_ACTION_KEY_HEADER);
    if (header === undefined) {
      next();
      return;
    }
    const source = loginSource(req);
    if (overLimit(guard, source, res)) return;
    const key = noticeKeySchema.safeParse(header);
    const notice = key.success ? await push.noticeForActionKey(req.params.id, key.data) : 'denied';
    if (notice === 'denied') {
      guard.refused(source, 'push_action_key_invalid');
      sendError(res, 401, 'push_action_key_invalid', 'this action key is not one this host holds');
      return;
    }
    if (!notice) {
      sendError(res, 404, 'push_notice_not_found', 'no such notice, or it has lapsed');
      return;
    }
    await actOnNotice(req.params.id, req.body, res);
  });
  router.get('/notices/:id', async (req, res, next) => {
    const header = req.get(PUSH_NOTICE_KEY_HEADER);
    if (header === undefined) {
      next();
      return;
    }
    const source = loginSource(req);
    if (overLimit(guard, source, res)) return;
    const key = noticeKeySchema.safeParse(header);
    const notice = key.success ? await push.noticeByKey(req.params.id, key.data) : 'denied';
    if (notice === 'denied') {
      guard.refused(source);
      sendError(res, 401, 'push_notice_key_invalid', 'this notice key is not one this host holds');
      return;
    }
    if (!notice) {
      sendError(res, 404, 'push_notice_not_found', 'no such notice, or it has lapsed');
      return;
    }
    res.set('cache-control', 'no-store');
    res.json({ notice } satisfies PushNoticeResponse);
  });
  return router;
}
