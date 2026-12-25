import { NOTICE_CATALOG_MAX, NOTICE_EVENT_LIMITS, NOTICE_EVENTS_MAX, NOTICE_GROUPS, type NoticeCatalogEntry, type NoticeEvent } from '../../contract/noticeLog.js';

// The app's notice events (POST /api/notice-events) read as untrusted
// input: a batch's first NOTICE_EVENTS_MAX, each one kept only when every
// field is what the contract says, within NOTICE_EVENT_LIMITS. What isn't
// is left out, not mended.

const KINDS = new Set(['shown', 'hidden', 'acted', 'disputed']);
const GROUPS = new Set<string>(NOTICE_GROUPS);
const NOTICE_ID = /^[a-z0-9][a-z0-9._-]*$/i;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const SESSION_ID = /^[A-Za-z0-9._:-]{1,120}$/;

const isString = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

function readParams(value: unknown): Record<string, string> | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > NOTICE_EVENT_LIMITS.params) return null;
  const params: Record<string, string> = {};
  for (const [key, param] of entries) {
    if (!isString(key, NOTICE_EVENT_LIMITS.actionChars) || typeof param !== 'string' || param.length > NOTICE_EVENT_LIMITS.paramChars) return null;
    params[key] = param;
  }
  return params;
}

/** One event as the contract has it, or null. */
export function readNoticeEvent(value: unknown): NoticeEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!isString(raw.at, 40) || !ISO_TIME.test(raw.at) || !Number.isFinite(Date.parse(raw.at))) return null;
  if (!isString(raw.noticeId, NOTICE_EVENT_LIMITS.idChars) || !NOTICE_ID.test(raw.noticeId)) return null;
  if (typeof raw.kind !== 'string' || !KINDS.has(raw.kind)) return null;
  if (typeof raw.sessionId !== 'string' || !SESSION_ID.test(raw.sessionId)) return null;
  if (raw.conversationId !== undefined && raw.conversationId !== null && !(typeof raw.conversationId === 'string' && SESSION_ID.test(raw.conversationId))) return null;
  if (raw.action !== undefined && !isString(raw.action, NOTICE_EVENT_LIMITS.actionChars)) return null;
  if (raw.group !== undefined && !(typeof raw.group === 'string' && GROUPS.has(raw.group))) return null;
  const params = readParams(raw.params);
  if (params === null) return null;
  return {
    at: raw.at, noticeId: raw.noticeId, kind: raw.kind as NoticeEvent['kind'], sessionId: raw.sessionId,
    ...(raw.conversationId !== undefined ? { conversationId: raw.conversationId as string | null } : {}),
    ...(raw.action !== undefined ? { action: raw.action as string } : {}),
    ...(params ? { params } : {}),
    ...(raw.group !== undefined ? { group: raw.group as NoticeEvent['group'] } : {}),
  };
}

/** A request body's events, or null when it has no `events` list. */
export function readNoticeEvents(body: unknown): NoticeEvent[] | null {
  const events = body && typeof body === 'object' ? (body as { events?: unknown }).events : undefined;
  if (!Array.isArray(events)) return null;
  return events.slice(0, NOTICE_EVENTS_MAX).map(readNoticeEvent).filter((event): event is NoticeEvent => event !== null);
}

/**
 * A request body's notice catalog: absent, or not wholly what the contract
 * says (an entry that isn't one, an id twice, more than
 * NOTICE_CATALOG_MAX): null, so no part of one is ever kept.
 */
export function readNoticeCatalog(body: unknown): NoticeCatalogEntry[] | null {
  const catalog = body && typeof body === 'object' ? (body as { catalog?: unknown }).catalog : undefined;
  if (!Array.isArray(catalog) || !catalog.length || catalog.length > NOTICE_CATALOG_MAX) return null;
  const entries: NoticeCatalogEntry[] = [];
  const ids = new Set<string>();
  for (const value of catalog) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const { id, group } = value as Record<string, unknown>;
    if (!isString(id, NOTICE_EVENT_LIMITS.idChars) || !NOTICE_ID.test(id) || ids.has(id)) return null;
    if (typeof group !== 'string' || !GROUPS.has(group)) return null;
    ids.add(id);
    entries.push({ id, group: group as NoticeCatalogEntry['group'] });
  }
  return entries;
}
