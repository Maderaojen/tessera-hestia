// The push relay's wire format, shared by
// the backend that sends (src/push.ts), the app that subscribes and the relay itself (push-relay/: the types and
// NOTIFICATION_KINDS, so keep this file free of imports).

/** What a notification shows, and the frontend path a tap opens. */
export type PushMessage = { title: string; body: string; url: string; tag: string };

/** The app's subscription through the relay: where to send, and the device's sealed token. */
export type RelaySubscription = { endpoint: string; credential: string };

/**
 * What a notification is about (api/src/push/index.ts Notice), for each device's
 * preferences to decide on, and in a reminder for the app to pick its
 * wording by.
 */
export const NOTIFICATION_KINDS = ['finished', 'approval', 'stalled', 'limit', 'attention'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * How much a notification asks of the person (./pushTiers.ts says which
 * event is in which; ADR 0125): 'needs_me' with a sound, 'done' without,
 * 'fyi' and 'silent' never pushed.
 */
export const PUSH_TIERS = ['needs_me', 'done', 'fyi', 'silent'] as const;
export type PushTier = (typeof PUSH_TIERS)[number];

/**
 * What a notification through a service that can read it carries. `HESTIA_PUSH_CONTENT` on the
 * backend; blank means DEFAULT_PUSH_CONTENT.
 * - 'full': the title and text, as always.
 * - 'reminder': only what wakes the app (PushReminder); the app fetches
 *   the notice from this host (GET /push/notices/:id). A device or relay
 *   that can't take a reminder gets a plain text saying only that
 *   something happened.
 * Web Push is encrypted end to end, so browsers get the full notice either way.
 */
export const PUSH_CONTENT_MODES = ['full', 'reminder'] as const;
export type PushContentMode = (typeof PUSH_CONTENT_MODES)[number];
export const DEFAULT_PUSH_CONTENT: PushContentMode = 'reminder';

/**
 * A reminder, version PUSH_REMINDER_VERSION: no title, no text, no
 * session. `id`: the notice to fetch from the host; `hostId`: which of the
 * app's hosts that is (absent for a subscription made without one: the
 * app's current host); `collapse`: an opaque key, the same for the same
 * chat's same kind of notification, so a newer one replaces the last.
 * `reminders` on a subscription is only ever this version: what the app
 * fetching in the background means is `appFetches`, apart from it.
 */
export const PUSH_REMINDER_VERSION = 1;
/**
 * `appFetches`: the app fetches the notice in the background itself and
 * shows it (a subscription with `appFetches: true`): on Android the relay
 * then sends a data-only message, which the app's own messaging service
 * draws; iOS needs nothing different (`mutable-content` wakes its
 * Notification Service Extension either way). A relay from before it drops
 * the field and sends what it always did.
 */
export type PushReminder = { v: typeof PUSH_REMINDER_VERSION; id: string; kind: NotificationKind; hostId?: string; collapse: string; appFetches?: true };

/**
 * The FCM data a reminder reaches the app with (push-relay/src/fcm.ts
 * fcmReminder): every value a string, as FCM data is; `host` '' for a
 * reminder without a hostId. The app reads it in three places, all by
 * these rules: the page (with readRelayReminderData),
 * Android's messaging service (NoticeReminder.java) and iOS's Notification
 * Service Extension (NoticeFetch.swift):
 * - `notice`: 1–64 of A–Z a–z 0–9 _ -, or the data is no reminder;
 * - `host`: absent or '' for none (the open app then asks its current
 *   host; the background code fetches nothing and the phone shows the
 *   app's wording); otherwise 1–64 of the same, or the data is no reminder
 *   (a relay never sends one: its parseReminder refuses such a hostId), so
 *   a notice is never asked of a host it wasn't meant for;
 * - `kind`: one of NOTIFICATION_KINDS, anything else (or none) read as
 *   'attention';
 * - `collapse`: 1–64 of the same, otherwise the notice id.
 * The cases are in ./fixtures/push-reminder-data.json, which the relay's,
 * the page's and both native tests read.
 */
export type RelayReminderData = { notice: string; kind: string; host: string; collapse: string };
export const RELAY_REMINDER_DATA_KEYS = ['notice', 'kind', 'host', 'collapse'] as const satisfies readonly (keyof RelayReminderData)[];
/** A reminder as read from its data: `host` null for none. */
export type RelayReminderRead = { notice: string; kind: NotificationKind; host: string | null; collapse: string };

const REMINDER_DATA_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** RelayReminderData's rules: the reminder in a notification's data, or null for one that isn't. */
export function readRelayReminderData(data: unknown): RelayReminderRead | null {
  const fields = (data ?? {}) as Partial<Record<keyof RelayReminderData, unknown>>;
  const { notice, kind, host, collapse } = fields;
  if (typeof notice !== 'string' || !REMINDER_DATA_ID.test(notice)) return null;
  if (host !== undefined && host !== '' && (typeof host !== 'string' || !REMINDER_DATA_ID.test(host))) return null;
  return {
    notice,
    kind: typeof kind === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(kind) ? (kind as NotificationKind) : 'attention',
    host: typeof host === 'string' && host ? host : null,
    collapse: typeof collapse === 'string' && REMINDER_DATA_ID.test(collapse) ? collapse : notice,
  };
}

/**
 * POST /push/subscriptions beside `relay` (capability push_reminders):
 * - `reminders`: the reminder version the app shows (PUSH_REMINDER_VERSION);
 *   it fetches the notice when opened or tapped. Absent: an app from before
 *   reminders, which gets plain text.
 * - `appFetches` (capability push_notice_keys): the app also fetches the
 *   notice in the background before the phone shows it. The host answers
 *   with a RelaySubscribeResponse: a key that reads notices and nothing
 *   else, for the app's background code, which never holds the login.
 * Legacy: `reminders: PUSH_LEGACY_APP_FETCHES` without `appFetches` is what
 * the apps of 2026-11-10 sent for "version 1, fetching in the background",
 * and a host reads it so. An app always sends `appFetches` with `reminders`
 * (true or false), so a later reminder version 2 stays unambiguous; to a
 * host without push_notice_keys it sends the legacy form instead, which a
 * host from before reads as it always did.
 */
export type RelaySubscribeRequest = { relay: RelaySubscription; hostId?: string; reminders?: number; appFetches?: boolean; appActs?: boolean };
export const PUSH_LEGACY_APP_FETCHES = 2;
/**
 * `actionKey` (capability push_notice_actions): only for a request with
 * `appFetches` and `appActs`, an app whose native code answers a notice
 * from the notification itself (PushNoticeActionRequest).
 */
export type RelaySubscribeResponse = { noticeKey: string; actionKey?: string };

/**
 * GET /push/notices/:id with this header, the notice key, instead of a
 * login: the same answer, and 401 `push_notice_key_invalid` for a key this
 * host didn't issue or no longer holds (the subscription was removed).
 */
export const PUSH_NOTICE_KEY_HEADER = 'x-hestia-notice-key';

/** POST <relay>/v1/send: a full message (every relay), or a reminder (a relay that takes them; an older one answers 400). */
export type RelaySendBody = { credential: string; message: PushMessage };
export type RelayReminderBody = { credential: string; reminder: PushReminder };

/**
 * GET /push/notices/:id (capability `push_reminders`): what a reminder was
 * about, kept on the host for PUSH_NOTICE_TTL_MS. `url` is this host's path,
 * without `?host=`: the app adds its own id for the host it asked. 404
 * `push_notice_not_found` once it has lapsed (or after a restart).
 */
/**
 * Since ADR 0125 (absent from an older host's; a device then goes by
 * `kind`, 'finished' as done and anything else as needs_me):
 * - `tier`: how the phone shows it — 'done' without a sound and, on
 *   Android, on its quiet channel.
 * - `thread`: an opaque key, the same for every notice about the same
 *   conversation (or page), for the phone to group them by (iOS
 *   threadIdentifier) and to clear them once it is opened.
 * - `quiet`: it replaces one about the same thing that already sounded
 *   (another confirmation in the same turn): shown without a sound.
 */
export type PushNotice = PushMessage & { kind: NotificationKind; createdAt: string; actions?: NoticeAction[]; tier?: PushTier; thread?: string; quiet?: true };

/**
 * A notice's `thread` when it is about a session: the app clears what the
 * phone shows of it once that chat is opened. One about no session has
 * `page:<its path>`.
 */
export function pushSessionThread(sessionId: string): string {
  return `session:${sessionId}`;
}
export type PushNoticeResponse = { notice: PushNotice };
export const PUSH_NOTICE_TTL_MS = 24 * 60 * 60_000;

/**
 * Answering a notice from the notification itself (capability
 * push_notice_actions; docs/specs/native-push.md §7): 'allow' and 'deny'
 * answer the confirmation the CLI waits on, as the app's own buttons do
 * (its first option, and its last: the "No" in every CLI read so far);
 * 'reply' sends one line: the note with that "No" for a confirmation, the
 * typed answer of a question, or a message once a reply has finished.
 * A notice lists the ones it takes in `actions` (absent: none); the phone
 * offers only those, and every one only once the phone is unlocked.
 */
export const NOTICE_ACTIONS = ['allow', 'deny', 'reply'] as const;
export type NoticeAction = (typeof NOTICE_ACTIONS)[number];
/** The longest line a reply from a notification takes. */
export const NOTICE_REPLY_MAX = 2000;

/**
 * POST /push/notices/:id/actions with this header, the action key handed
 * out with the notice key (RelaySubscribeResponse), instead of a login: for
 * the app's native code acting on a notification while the page isn't
 * running. 401 `push_action_key_invalid` for a key this host doesn't hold.
 * The key answers the notices sent to its own device and nothing else.
 */
export const PUSH_ACTION_KEY_HEADER = 'x-hestia-action-key';

/**
 * `requestId`: the phone's own id for this tap (1 per tap, kept across its
 * retries). The same id again gets the first answer again, never a second
 * answer to the CLI; a notice already answered with another id gets 409
 * `push_notice_answered`. Other refusals (409): `push_notice_action_unavailable`
 * (this notice doesn't take that action), `push_notice_resolved` (the CLI
 * no longer waits on what the notice was about: answered elsewhere, or
 * another prompt now), `push_notice_action_unconfirmed` (the answer couldn't
 * be confirmed on the CLI's screen, so nothing was confirmed: open the app).
 */
export type PushNoticeActionRequest = { action: NoticeAction; text?: string; requestId: string };
export type PushNoticeActionResponse = { action: NoticeAction; done: true };
export const NOTICE_ACTION_REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * What one subscribed device wants to be told (capability
 * `push_preferences`; docs/specs/native-push.md「通知等級」). Kept with the
 * subscription on the backend, since the backend decides what to send. A
 * subscription without them (made before, or by an older frontend) gets
 * DEFAULT_PUSH_PREFERENCES.
 * - level 'all': every notification, a finished reply included;
 *   'needs_me': only what waits on the user (a confirmation, a session that
 *   looks stuck, a usage limit, a delegation or branch line that needs
 *   them); 'off': nothing, the subscription kept.
 * - finishedMinMinutes: a finished reply only for a turn that took at least
 *   this long, from the message that started it; 0 for any.
 */
export const PUSH_LEVELS = ['all', 'needs_me', 'off'] as const;
export type PushLevel = (typeof PUSH_LEVELS)[number];
export const PUSH_FINISHED_MIN_MINUTES = [0, 1, 3, 5, 10] as const;
export type PushFinishedMinMinutes = (typeof PUSH_FINISHED_MIN_MINUTES)[number];
export type PushPreferences = { level: PushLevel; finishedMinMinutes: PushFinishedMinMinutes };
export const DEFAULT_PUSH_PREFERENCES: PushPreferences = { level: 'all', finishedMinMinutes: 0 };

/**
 * POST /push/subscriptions/preferences: a subscription's preferences, by
 * the Web Push endpoint or the relay credential it was made with; with
 * `preferences`, those fields are changed first. Answers
 * PushPreferencesResponse, or 404 `push_subscription_not_found`.
 */
export type PushPreferencesRequest = ({ endpoint: string } | { credential: string }) & { preferences?: Partial<PushPreferences> };
export type PushPreferencesResponse = { preferences: PushPreferences };

/**
 * POST /push/presence (capability `push_presence`): a screen showing a
 * session's chat, sent again every PUSH_PRESENCE_HEARTBEAT_MS while it is
 * in front of the user, and with `sessionId: null` when it stops. While any
 * screen reports a session, nothing is pushed about it. `viewerId`: the
 * screen's own random id. A report not renewed within PUSH_PRESENCE_TTL_MS
 * lapses, so a screen that goes away silently never mutes a session for
 * long. Answers 204.
 */
export type PushPresenceRequest = { viewerId: string; sessionId: string | null };
export const PUSH_PRESENCE_HEARTBEAT_MS = 25_000;
export const PUSH_PRESENCE_TTL_MS = 60_000;
