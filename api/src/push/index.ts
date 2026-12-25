import { createHash, randomBytes } from 'node:crypto';
import { PUSH_SUBSCRIPTIONS_PATH, pushContentMode } from '../config.js';
import { t, type MessageKey } from '../i18n/index.js';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { isLoginSessionLive, onLoginSessionEnded } from '../auth/index.js';
import { wakePoller } from '../host-load/poll-cadence.js';
import {
  DEFAULT_PUSH_PREFERENCES, PUSH_PRESENCE_TTL_MS, PUSH_REMINDER_VERSION, pushSessionThread,
  type NotificationKind, type PushMessage, type PushNotice, type PushPreferences, type PushReminder, type PushTier, type RelaySubscription,
} from '../contract/push.js';
import { PUSH_LEVEL_TIERS, pushEventKind, pushTier, type PushEvent } from '../contract/pushTiers.js';
import { __resetNoticesForTests, getNotice, keepNotice, type NoticeAnswering } from './notices.js';

export { getNotice };
export type { NoticeAnswering };
import { TRANSPORTS, parseReference, parseSubscription, resolve } from './transports.js';
import type { AnyPushTransport, StoredEntry } from './transport.js';
import { publicKey, type PushSubscription } from './webPush.js';

export type { NotificationKind, PushEvent, PushMessage, PushPreferences, RelaySubscription, PushSubscription };
export { publicKey };

// Notifications to the browsers and apps that turned them on (Settings →
// 通知). This file keeps the subscriptions and decides what is sent to
// whom; how each kind of subscription is delivered to is its transport's
// (push/transport.ts): browsers get Web Push (push/webPush.ts), the
// iOS/Android app goes through a relay (push/relay.ts).

// hostId: what the subscribing frontend calls this backend in its own host
// list. A frontend can talk to several backends, so a notification's link
// carries it (see linkFor) for a tap to open this host's chat, not
// whichever host the app happens to be on. Absent for subscriptions made
// before frontends had hosts.
// preferences: what the device wants to be told (contract/push.ts);
// absent means DEFAULT_PUSH_PREFERENCES.
// noticeKeyHash: the SHA-256 of the notice key handed to an app that
// fetches notices in the background (contract/push.ts RelaySubscribeRequest);
// the key itself is never kept. It goes with the subscription: removing
// one (turned off, or the relay saying the app is gone) revokes it.
// loginSession: the login it was made with (auth/index.ts
// loginSessionIdForRequest); revoking that login removes it, notice key
// and all (forgetLoginSession). Absent for one made before it was kept, or
// without a login.
// actionKeyHash: the same for the action key of an app that answers
// notices from the notification (contract/push.ts PUSH_ACTION_KEY_HEADER).
type Bookkeeping = { createdAt: string; hostId?: string; preferences?: PushPreferences; noticeKeyHash?: string; actionKeyHash?: string; loginSession?: string };
// The transport's own fields (Web Push entries keep the shape they always
// had; a relay one sits under `relay`) with the bookkeeping beside them.
type StoredSubscription = StoredEntry & Bookkeeping;

// Readable by this user only: it holds each device's push credentials.
const subscriptionsFile = jsonFileStore<StoredSubscription[]>({ path: PUSH_SUBSCRIPTIONS_PATH, empty: () => [], mode: 0o600 });

let subscriptions: StoredSubscription[] = [];

async function loadSubscriptions(): Promise<StoredSubscription[]> {
  subscriptions = await subscriptionsFile.load();
  return subscriptions;
}

function persist(): Promise<void> {
  return subscriptionsFile.save(subscriptions);
}

// null for an entry no transport knows: kept, never sent to.
function identity(entry: StoredSubscription): string | null {
  const resolved = resolve(entry);
  return resolved ? resolved.transport.identity(resolved.target) : null;
}

// Subscribing again with the same target keeps the preferences it had.
async function add(transport: AnyPushTransport, target: unknown, extra: Partial<Omit<Bookkeeping, 'createdAt' | 'preferences'>>): Promise<void> {
  const id = transport.identity(target);
  const list = await loadSubscriptions();
  const previous = list.find((existing) => identity(existing) === id);
  const entry: StoredSubscription = { ...transport.stored(target), createdAt: new Date().toISOString(), ...extra };
  const kept = previous?.preferences ? { ...entry, preferences: previous.preferences } : entry;
  subscriptions = [...list.filter((existing) => identity(existing) !== id), kept];
  await persist();
}

async function remove(id: string): Promise<void> {
  const list = await loadSubscriptions();
  subscriptions = list.filter((entry) => identity(entry) !== id);
  await persist();
}

/**
 * A POST /push/subscriptions body (whichever transport takes it,
 * push/transports.ts) subscribed under `hostId`. A device that fetches
 * notices in the background (Subscribing.fetchesNotices) gets a new notice
 * key each time it subscribes, replacing the last; null for any other.
 * `loginSession`: the login it's made with (Bookkeeping). `{ invalid }`:
 * no transport takes the body.
 */
export async function subscribe(body: unknown, context: { hostId?: string; loginSession?: string | null } = {}): Promise<{ noticeKey: string | null; actionKey: string | null } | { invalid: string }> {
  const parsed = parseSubscription(body);
  if ('error' in parsed) return { invalid: parsed.error };
  const noticeKey = parsed.fetchesNotices ? randomBytes(32).toString('base64url') : null;
  // Only beside a notice key: the same device, the same lifetime.
  const actionKey = noticeKey && parsed.actsOnNotices ? randomBytes(32).toString('base64url') : null;
  await add(parsed.transport, parsed.target, {
    ...(context.hostId ? { hostId: context.hostId } : {}),
    ...(context.loginSession ? { loginSession: context.loginSession } : {}),
    ...(noticeKey ? { noticeKeyHash: hashNoticeKey(noticeKey) } : {}),
    ...(actionKey ? { actionKeyHash: hashNoticeKey(actionKey) } : {}),
  });
  return { noticeKey, actionKey };
}

/**
 * A login taken back (auth/index.ts onLoginSessionRevoked): every subscription
 * made with it goes, and with them their notice keys, so a device let go
 * of reads nothing more and is sent nothing more.
 */
export async function forgetLoginSession(loginSession: string): Promise<void> {
  const list = await loadSubscriptions();
  const kept = list.filter((entry) => entry.loginSession !== loginSession);
  if (kept.length === list.length) return;
  subscriptions = kept;
  await persist();
}

function withoutActionKey(entry: StoredSubscription): StoredSubscription {
  const rest = { ...entry };
  delete rest.actionKeyHash;
  return rest;
}

/**
 * A login that lapsed (auth/index.ts onLoginSessionEnded, 'expired'): its
 * subscriptions stay, notice keys and all, so a phone not opened for a
 * while is still told and can still read what it's told — but no action key outlives its login:
 * answering a prompt is acting on this host. How many keys went.
 */
export async function dropActionKeys(loginSession: string): Promise<number> {
  const list = await loadSubscriptions();
  let dropped = 0;
  subscriptions = list.map((entry) => {
    if (entry.loginSession !== loginSession || !entry.actionKeyHash) return entry;
    dropped += 1;
    return withoutActionKey(entry);
  });
  if (dropped) await persist();
  return dropped;
}

/**
 * At startup (main.ts): an action key whose login no longer holds (it
 * ended while nothing listened, or the news was lost) goes, as on
 * dropActionKeys; `isLive` is auth/index.ts isLoginSessionLive. How many went.
 */
export async function reconcileLogins(isLive: (loginSession: string) => boolean): Promise<number> {
  const list = await loadSubscriptions();
  let dropped = 0;
  subscriptions = list.map((entry) => {
    if (!entry.actionKeyHash || (entry.loginSession && isLive(entry.loginSession))) return entry;
    dropped += 1;
    return withoutActionKey(entry);
  });
  if (dropped) await persist();
  return dropped;
}

onLoginSessionEnded((loginSession, how) => {
  const done = how === 'revoked' ? forgetLoginSession(loginSession) : dropActionKeys(loginSession);
  done.catch((err: unknown) => console.warn('[push] push_login_end_failed: what a login ended took with it could not be dropped', err));
});

function hashNoticeKey(key: string): string {
  return createHash('sha256').update(key).digest('base64url');
}

/**
 * A notice read with a notice key instead of a login (GET /push/notices/:id
 * with PUSH_NOTICE_KEY_HEADER): 'denied' for a key no subscription here
 * holds, null for a notice that lapsed or one of a kind the key's device
 * doesn't want told (its preferences, as sendToAll reads them: it was
 * never sent one). Keys are 256 random bits, compared by their digest.
 */
export async function noticeByKey(id: string, key: string, now = Date.now()): Promise<PushNotice | null | 'denied'> {
  if (!key) return 'denied';
  const digest = hashNoticeKey(key);
  const list = await loadSubscriptions();
  const entry = list.find((candidate) => candidate.noticeKeyHash === digest);
  if (!entry) return 'denied';
  const notice = getNotice(id, now);
  return notice && wantsTier(entry.preferences, storedTier(notice)) ? notice : null;
}

// A kept notice's tier (every one kept here has it; by its kind for safety).
function storedTier(notice: PushNotice): PushTier {
  return notice.tier ?? (notice.kind === 'finished' ? 'done' : 'needs_me');
}

/**
 * The notice an action key may answer (POST /push/notices/:id/actions with
 * PUSH_ACTION_KEY_HEADER): 'denied' for a key no subscription here holds
 * or whose login no longer does,
 * null for a notice that lapsed or one its device was never sent (its
 * preferences, as noticeByKey reads them).
 */
export async function noticeForActionKey(id: string, key: string, now = Date.now()): Promise<PushNotice | null | 'denied'> {
  if (!key) return 'denied';
  const digest = hashNoticeKey(key);
  const list = await loadSubscriptions();
  const entry = list.find((candidate) => candidate.actionKeyHash === digest);
  // Checked on every use, not only when the login's end is told: a key
  // whose login no longer holds (or that has none) answers nothing.
  if (!entry || !entry.loginSession || !isLoginSessionLive(entry.loginSession)) return 'denied';
  const notice = getNotice(id, now);
  return notice && wantsTier(entry.preferences, storedTier(notice)) ? notice : null;
}

// The message's in-app path, tagged with the host it's for: ?host=<the
// frontend's id for this backend>, the link format every app version reads
// (a newer one reads it into its address, /h/<host>/…, web
// shell/hosts/hostAddress.ts readAppLink; a production app doesn't update
// itself, so the format stays).
function linkFor(url: string, hostId: string | undefined): string {
  if (!hostId) return url;
  return `${url}${url.includes('?') ? '&' : '?'}host=${encodeURIComponent(hostId)}`;
}

/**
 * The subscription a POST /push/subscriptions/remove or /preferences body
 * names, by the fields its transport tells them apart by; null when it
 * names none.
 */
export function subscriptionRef(body: unknown): string | null {
  return parseReference(body);
}

/** Forgets the subscription `ref` (subscriptionRef) names. */
export function unsubscribe(ref: string): Promise<void> {
  return remove(ref);
}

// A subscription's preferences, with `changes` applied first; null when
// there's no such subscription.
export async function preferences(ref: string, changes: Partial<PushPreferences> = {}): Promise<PushPreferences | null> {
  const list = await loadSubscriptions();
  const entry = list.find((candidate) => identity(candidate) === ref);
  if (!entry) return null;
  const current = { ...DEFAULT_PUSH_PREFERENCES, ...entry.preferences };
  if (Object.keys(changes).length === 0) return current;
  const next = { ...current, ...changes };
  subscriptions = list.map((candidate) => (candidate === entry ? { ...candidate, preferences: next } : candidate));
  await persist();
  return next;
}

// Which sessions a screen is showing right now (POST /push/presence;
// contract/push.ts PushPresenceRequest), so nothing is pushed about a chat
// the user is looking at. Memory only: after a restart every session counts
// as unseen until its screens report again, which errs toward sending.

type Viewing = { sessionId: string; until: number };
const viewers = new Map<string, Viewing>();

// A screen showing a session (renewed by each heartbeat), or nothing
// (sessionId null: it left the chat or went to the background).
export function notePresence(viewerId: string, sessionId: string | null, now = Date.now()): void {
  prune(now);
  if (sessionId === null) viewers.delete(viewerId);
  else {
    viewers.set(viewerId, { sessionId, until: now + PUSH_PRESENCE_TTL_MS });
    // Someone looks at it: the poller follows closely again (its idle backoff ends).
    wakePoller();
  }
}

export function isViewed(sessionId: string, now = Date.now()): boolean {
  for (const viewing of viewers.values()) {
    if (viewing.sessionId === sessionId && viewing.until > now) return true;
  }
  return false;
}

// Lapsed reports, so screens that went away silently don't pile up.
function prune(now: number): void {
  for (const [viewerId, viewing] of viewers) if (viewing.until <= now) viewers.delete(viewerId);
}

// What a notification is about, for each device's preferences to decide on
// (contract/push.ts PushPreferences): its event, whose tier and wording
// kind contract/pushTiers.ts gives (ADR 0125) — fyi and silent are never
// sent; turnMs, for something done, how long its turn took.
// sessionId: the session it is about; nothing is sent while a screen shows
// it (notePresence), and the phone groups and clears by it (thread).
// quiet: it replaces one about the same thing that already sounded.
// answering: what the notification can answer (push/notices.ts), for a
// device that answers from it; `detail`, a line about it (the command a
// confirmation is for) added to the kept notice only, which the device
// fetches from this host: never in what a relay carries.
export type Notice = { event: PushEvent; sessionId?: string; turnMs?: number | null; answering?: NoticeAnswering; detail?: string; quiet?: boolean };

export function wants(stored: PushPreferences | undefined, notice: Pick<Notice, 'event' | 'turnMs'>): boolean {
  return wantsTier(stored, pushTier(notice.event), notice.turnMs);
}

// The device's level (as it was stored) takes the tier; something done
// only for a turn at least finishedMinMinutes long — one of unknown length
// is told: when unsure, send.
function wantsTier(stored: PushPreferences | undefined, tier: PushTier, turnMs?: number | null): boolean {
  const { level, finishedMinMinutes } = { ...DEFAULT_PUSH_PREFERENCES, ...stored };
  if (!PUSH_LEVEL_TIERS[level].includes(tier)) return false;
  if (tier !== 'done') return true;
  return !(finishedMinMinutes > 0 && typeof turnMs === 'number' && turnMs < finishedMinMinutes * 60_000);
}

// A reminder in place of the notice (contract/push.ts PushContentMode),
// for every device behind a transport that can read what it carries. The
// notice is kept for the app to fetch; `message` is what a device or relay
// that can't take a reminder gets instead: that something happened, and
// a tap opening the host.
type ReminderPlan = { id: string; kind: NotificationKind; collapse: string };

const REMINDER_TEXT = {
  finished: 'push.reminder.finished',
  approval: 'push.reminder.approval',
  stalled: 'push.reminder.stalled',
  limit: 'push.reminder.limit',
  attention: 'push.reminder.attention',
} as const satisfies Record<NotificationKind, MessageKey>;

function reminderFor(plan: ReminderPlan, hostId: string | undefined): { message: PushMessage; reminder: PushReminder } {
  return {
    message: { title: t('push.reminder.title'), body: t(REMINDER_TEXT[plan.kind]), url: linkFor('/', hostId), tag: plan.collapse },
    reminder: { v: PUSH_REMINDER_VERSION, id: plan.id, kind: plan.kind, ...(hostId ? { hostId } : {}), collapse: plan.collapse },
  };
}

// The same chat's same kind of notification replaces the last one; the
// tag would name the session, so the relay is given a digest of it.
function collapseKey(tag: string): string {
  return createHash('sha256').update(tag).digest('base64url').slice(0, 22);
}

// What the phone groups a notice under and clears once it is opened
// (PushNotice.thread): its session's, else its page's. Only in the kept
// notice, which the device fetches from this host: never to the relay.
function threadKey(notice: Notice, message: PushMessage): string {
  return notice.sessionId ? pushSessionThread(notice.sessionId) : `page:${message.url}`;
}

// To every subscribed browser and app that wants it (wants), unless a
// screen is showing the session it's about, each through its own transport.
// One the transport says is gone (404/410: unsubscribed, app removed) is
// forgotten; any other failure (a timeout, a relay that's down) is left for
// the next message.
export async function sendToAll(message: PushMessage, notice: Notice): Promise<void> {
  if (notice.sessionId && isViewed(notice.sessionId)) return;
  const list = (await loadSubscriptions()).filter((entry) => wants(entry.preferences, notice));
  if (list.length === 0) return;
  let plan: ReminderPlan | null = null;
  const reminding = pushContentMode(process.env) === 'reminder';
  const gone = new Set<string>();
  await Promise.all(list.map(async (entry) => {
    const resolved = resolve(entry);
    if (!resolved) return;
    const { transport, target } = resolved;
    try {
      if (reminding && transport.readsContent) {
        plan ??= {
          id: keepNotice(
            notice.detail ? { ...message, body: `${message.body}\n${notice.detail}` } : message,
            { event: notice.event, thread: threadKey(notice, message), quiet: !!notice.quiet },
            notice.answering,
          ),
          kind: pushEventKind(notice.event),
          collapse: collapseKey(message.tag),
        };
        await transport.send(target, reminderFor(plan, entry.hostId));
      } else {
        await transport.send(target, { message: { ...message, url: linkFor(message.url, entry.hostId) }, reminder: null });
      }
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) gone.add(transport.identity(target));
      else console.warn(`[push] sending to ${transport.where(target)} failed`, status ?? err);
    }
  }));
  if (gone.size > 0) {
    subscriptions = (await loadSubscriptions()).filter((entry) => !gone.has(identity(entry) ?? ''));
    await persist();
  }
}

export function __resetForTests(): void {
  for (const transport of TRANSPORTS) transport.reset?.();
  __resetNoticesForTests();
  subscriptionsFile.reset();
  subscriptions = [];
  viewers.clear();
}
