import { randomBytes } from 'node:crypto';
import { PUSH_NOTICE_TTL_MS, type NoticeAction, type PushMessage, type PushNotice } from '../contract/push.js';
import { PUSH_EVENTS, type PushEvent } from '../contract/pushTiers.js';

// What a reminder was about (contract/push.ts PushContentMode 'reminder'):
// the full notice stays here, for the app to fetch with its own login
// (GET /api/push/notices/:id), while the relay and the push services only
// carry its id. Memory only and short-lived: after a restart or
// PUSH_NOTICE_TTL_MS the app shows its plain wording and opens the host.
//
// A notice that can be answered from the notification (contract/push.ts
// NOTICE_ACTIONS) also keeps what it answers (NoticeAnswering), here and
// never in what is sent, and the one answer it was given (claimAnswer).

// Plenty for a day of notifications; the oldest goes first past it.
const MAX_NOTICES = 500;

/**
 * What a notice answers (services/noticeActions.ts): the session it's
 * about, the prompt the CLI showed when it was sent (its
 * PendingInteraction.toolUseId; null for a finished reply, answered with a
 * message), and the actions the notification offers.
 */
export type NoticeAnswering = { sessionId: string; promptId: string | null; actions: NoticeAction[] };

type Answer = { requestId: string; result: Promise<unknown> };
type Kept = { notice: PushNotice; until: number; answering?: NoticeAnswering; answer?: Answer };

const notices = new Map<string, Kept>();

function prune(now: number): void {
  for (const [id, kept] of notices) if (kept.until <= now) notices.delete(id);
  while (notices.size > MAX_NOTICES) notices.delete(notices.keys().next().value!);
}

/** What a kept notice is about: its event (contract/pushTiers.ts), and the PushNotice fields that go with it. */
export type NoticeAbout = PushEvent | { event: PushEvent; thread?: string; quiet?: boolean };

/**
 * Keeps a notice; its id is unguessable, though reading it needs a login
 * (or the device's notice key) anyway. With `answering`, the notice lists
 * its actions.
 */
export function keepNotice(message: PushMessage, about: NoticeAbout, answering?: NoticeAnswering, now = Date.now()): string {
  const id = randomBytes(16).toString('base64url');
  const { event, thread, quiet } = typeof about === 'string' ? { event: about, thread: undefined, quiet: false } : about;
  const notice: PushNotice = {
    ...message, kind: PUSH_EVENTS[event].kind, tier: PUSH_EVENTS[event].tier, createdAt: new Date(now).toISOString(),
    ...(thread ? { thread } : {}), ...(quiet ? { quiet: true as const } : {}),
  };
  if (answering && answering.actions.length > 0) notice.actions = [...answering.actions];
  notices.set(id, { notice, until: now + PUSH_NOTICE_TTL_MS, ...(answering && answering.actions.length > 0 ? { answering } : {}) });
  prune(now);
  return id;
}

export function getNotice(id: string, now = Date.now()): PushNotice | null {
  prune(now);
  return notices.get(id)?.notice ?? null;
}

/** A notice with what it answers; null when it lapsed. `answering` absent: it takes no action. */
export function noticeAnswering(id: string, now = Date.now()): { notice: PushNotice; answering: NoticeAnswering | null } | null {
  prune(now);
  const kept = notices.get(id);
  return kept ? { notice: kept.notice, answering: kept.answering ?? null } : null;
}

/**
 * A notice is answered once. The first tap (`requestId`) runs `answer`;
 * the same tap again (a phone retrying after a lost answer) gets that
 * run's result, never a second run; another tap gets 'answered'. A run
 * whose result `kept` says sent nothing frees the notice for another tap.
 * 'lapsed' when the notice is gone.
 */
export async function claimAnswer<R>(
  id: string,
  requestId: string,
  answer: () => Promise<R>,
  kept: (result: R) => boolean,
  now = Date.now(),
): Promise<R | 'answered' | 'lapsed'> {
  prune(now);
  const entry = notices.get(id);
  if (!entry) return 'lapsed';
  if (entry.answer) return entry.answer.requestId === requestId ? (entry.answer.result as Promise<R>) : 'answered';
  const result = answer();
  const claim: Answer = { requestId, result };
  entry.answer = claim;
  try {
    const settled = await result;
    if (!kept(settled) && entry.answer === claim) delete entry.answer;
    return settled;
  } catch (err) {
    if (entry.answer === claim) delete entry.answer;
    throw err;
  }
}

export function __resetNoticesForTests(): void {
  notices.clear();
}
