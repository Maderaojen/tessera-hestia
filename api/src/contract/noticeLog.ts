// The notice log's wire format: what the app
// reports about the chat's notices — each one the notice catalog names — so the host can line them up with the
// signals it read off the CLI and find the notices that were wrong or
// missing. Only added to, never changed (the app and the host update apart).

/** What happened to a notice on screen. `disputed`: the person pressed 「這則不對」 on it. */
export type NoticeEventKind = 'shown' | 'hidden' | 'acted' | 'disputed';

export type NoticeEvent = {
  /** ISO time, the app's clock. */
  at: string;
  /** The catalog's id, e.g. `chat.delivery.unconfirmed`. */
  noticeId: string;
  kind: NoticeEventKind;
  sessionId: string;
  conversationId?: string | null;
  /** Which of the notice's buttons, for `acted`. */
  action?: string;
  /** The notice's own parameters as shown (a tool name, a time): short strings only. */
  params?: Record<string, string>;
  /**
   * The catalog's group of the notice, so
   * the host can tell a 要你回應 notice without the catalog. Added
   * 2026-12-14, optional.
   */
  group?: NoticeGroup;
};

/** The catalog's four groups: 要你回應, 送出與紀錄, 工作階段狀態, 背景與 Hestia 的工作. */
export const NOTICE_GROUPS = ['respond', 'delivery', 'session', 'background'] as const;
export type NoticeGroup = typeof NOTICE_GROUPS[number];

/** A notice the app's catalog has: its id and group. */
export type NoticeCatalogEntry = { id: string; group: NoticeGroup };

/**
 * POST /api/notice-events (capability `notice_events`): a batch from one
 * app. `catalog` (added 2026-12-14, optional): the app's whole notice
 * catalog, sent with its first batch of a day and again when it changes;
 * the host keeps it in the day's journal and rule notice.unknown-id
 * compares the events with it. A catalog with an entry that isn't one, or
 * more than NOTICE_CATALOG_MAX, is left out whole (a part of one would make
 * ids look unknown); the events still count.
 */
export type NoticeEventsRequest = { events: NoticeEvent[]; catalog?: NoticeCatalogEntry[] };
export type NoticeEventsResponse = { accepted: number };

/** At most this many events in one batch; the rest of a larger one is refused. */
export const NOTICE_EVENTS_MAX = 200;

/** At most this many notices in a catalog sent (NoticeEventsRequest.catalog). */
export const NOTICE_CATALOG_MAX = 500;

/** GET /meta's capability while the notice log is loaded. */
export const NOTICE_EVENTS_CAPABILITY = 'notice_events';
export const NOTICE_LOG_MODULE_ID = 'notice-log';

/** What one event may carry, at most: longer is refused. */
export const NOTICE_EVENT_LIMITS = { idChars: 120, actionChars: 80, params: 12, paramChars: 200 } as const;

/**
 * The reconcile rules' fixed ids: each
 * finding says which one found it. Only added to.
 */
export const NOTICE_RULE_IDS = [
  'delivery.false-unconfirmed',
  'respond.missing',
  'screen.unrecognized',
  'notice.flicker',
  'notice.unknown-id',
  'delivery.false-cancelled',
  'notice.disputed',
] as const;
export type NoticeRuleId = typeof NOTICE_RULE_IDS[number];

/** Where a finding's evidence is: a line of a day's journal (`<day>.ndjson:<line>`, from 1) and a short excerpt of it. */
export type NoticeEvidence = { ref: string; at: string; excerpt: string };

/**
 * One thing a rule found: `key` names it, so the same thing is found once
 * (a send by its time, a screen by its normalized text); `facts` are the
 * rule's own measures (counts, durations, the CLI).
 */
export type NoticeFinding = {
  rule: NoticeRuleId;
  key: string;
  /** When the pass found it. */
  foundAt: string;
  sessionId: string | null;
  facts: Record<string, string | number | boolean | null>;
  evidence: NoticeEvidence[];
};

/**
 * GET /api/notice-log/findings?day=YYYY-MM-DD (and `hestia notice-log
 * findings [day]`): a day's findings, with the notice ids the app reported
 * that day (rule notice.unknown-id compares them with the app's catalog).
 */
export type NoticeFindingsResponse = { day: string; findings: NoticeFinding[]; noticeIdsSeen: string[] };
