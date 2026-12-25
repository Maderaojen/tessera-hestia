import { Router } from 'express';
import * as registry from '../registry/index.js';
import * as sessionStream from '../streams/session-stream.js';
import type { SessionEvent, SessionListEvent, SessionTrashed } from '../contract/sessions.js';
import { discardedDraft } from '../sync/draftLaunch.js';
import type { SessionDto } from '../contract/sessions.js';
import { type PublicManagedSession, sessionFor, toPublicManagedSession, toSessionDto, wantsSessionV1, withoutLegacyFields } from '../session-dto/index.js';
import { observeIncluded, type IncludedStreamEvent } from '../streams/included-events.js';
import { streamRoute } from '../streams/sse.js';
import type { StreamProducer, StreamRequest } from '../streams/types.js';
import type { ReplyDraftEvent } from '../contract/replyDraft.js';
import { currentReplyDraft, observeReplyDraft } from '../sync/replyDraft.js';

export const eventsRouter = Router();

// The events carry the stored record (streams/session-stream.ts); its DTO is made
// here, once per event however many streams are open: the store hands the
// same event object to every listener.
const eventDtos = new WeakMap<SessionChange, PublicManagedSession>();
type SessionChange = Exclude<sessionStream.SessionEvent, { type: 'deleted' }>;
const eventV1Dtos = new WeakMap<SessionChange, SessionDto>();
function publicSessionOf(event: SessionChange): PublicManagedSession {
  let dto = eventDtos.get(event);
  if (!dto) {
    dto = toPublicManagedSession(event.session);
    eventDtos.set(event, dto);
  }
  return dto;
}
// What a stream that asked for the contract-v1 session gets (wantsSessionV1).
function sessionOfEvent(req: { query?: unknown }, event: SessionChange): SessionDto | PublicManagedSession {
  if (!wantsSessionV1(req)) return publicSessionOf(event);
  let dto = eventV1Dtos.get(event);
  if (!dto) {
    dto = toSessionDto(event.session);
    eventV1Dtos.set(event, dto);
  }
  return dto;
}

// Event types a client asks for on top of the session events, as
// `?include=draft` (comma-separated); a module adds its own kinds
// (HestiaModule.streamEvents, streams/included-events.ts). Only a client
// that knows a type gets it: clients from before the trash take an event
// they don't know on the list stream for a deleted session.
function included(req: Pick<StreamRequest, 'query'>): Set<string> {
  const values = ([] as unknown[]).concat(req.query.include ?? []);
  return new Set(values.flatMap((value) => (typeof value === 'string' ? value.split(',').map((part) => part.trim()) : [])));
}

// Every session, for the session lists (contract v1): the whole list on
// connect, then each change as it is published — what the lists used to
// poll GET /sessions for every few seconds. Subscribed before the list is
// read, and whatever arrives meanwhile is sent after it, so no change falls
// between the two. An EventSource reconnects on its own and gets a fresh
// snapshot, so nothing missed while disconnected stays missed.
// Mounted ahead of the per-session routes (server.ts): /sessions/events
// would otherwise read as a session id.
export const sessionListStream: StreamProducer = async (req, open) => {
  const sink = open();
  let backlog: (SessionListEvent | IncludedStreamEvent)[] | null = [];
  const forward = (next: SessionListEvent | IncludedStreamEvent) => {
    if (backlog) backlog.push(next);
    else sink.send(next);
  };
  const unsubscribe = sessionStream.observeAll((sessionId, event) => {
    const listEvent: SessionListEvent = event.type === 'deleted'
      ? { type: 'deleted', sessionId, ...(event.trashed ? { trashed: event.trashed } : {}) }
      : { type: event.type, session: withoutLegacyFields(publicSessionOf(event)) };
    forward(listEvent);
  });
  const unsubscribeModules = observeIncluded(included(req), forward);
  sink.onClose(() => {
    unsubscribe();
    unsubscribeModules();
  });
  const sessions = await registry.listSessions();
  sink.send({ type: 'snapshot', sessions: sessions.map(toSessionDto) } satisfies SessionListEvent);
  for (const event of backlog) sink.send(event);
  backlog = null;
};
eventsRouter.get('/events', streamRoute(sessionListStream));

// A create-and-launch's session discarded after its first launch was
// cancelled or failed says why (sync/draftLaunch.ts), so the app can
// go back to its draft; one moved to the trash says so, and why its tmux
// ended (a terminal session's own exit: the app offers to undo it).
function deletedEvent(sessionId: string, trashed: SessionTrashed | undefined): SessionEvent {
  const discarded = discardedDraft(sessionId);
  return { type: 'deleted', ...(discarded ? { discarded } : {}), ...(trashed ? { trashed } : {}) };
}

// Push-based replacement for the frontend polling GET /sessions/:id on a
// timer: subscribes to registry.updateSession's own publish call (see
// streams/session-stream.ts), so a state change reaches the client the moment the
// backend itself notices it, without an extra frontend-side poll interval
// stacked on top. Sends the current state immediately on connect, then
// again only on each real change.
export const sessionEventsStream: StreamProducer = async (req, open) => {
  const session = await registry.getSession(req.params.id!);
  if (!session) return { status: 404, code: 'not_found', message: 'not found' };

  const sink = open();
  sink.send({ type: 'update', session: sessionFor(req, session) });

  const unsubscribe = sessionStream.subscribe(session.id, (event) => {
    sink.send(event.type === 'deleted' ? deletedEvent(session.id, event.trashed) : { type: event.type, session: sessionOfEvent(req, event) });
    if (event.type === 'deleted') sink.end();
  });
  const unsubscribeModules = observeIncluded(included(req), (event) => { if (event.sessionId === session.id) sink.send(event); });
  // The reply being written (`include=draft`, contract replyDraft.ts): what
  // is shown now, then each change.
  let unsubscribeDraft = () => {};
  if (included(req).has('draft')) {
    unsubscribeDraft = observeReplyDraft((event) => { if (event.sessionId === session.id) sink.send(event); });
    const draft = currentReplyDraft(session.id);
    if (draft) sink.send({ type: 'draft', sessionId: session.id, draft } satisfies ReplyDraftEvent);
  }
  sink.onClose(() => {
    unsubscribe();
    unsubscribeModules();
    unsubscribeDraft();
  });
};
eventsRouter.get('/:id/events', streamRoute(sessionEventsStream));
