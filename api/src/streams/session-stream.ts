import type { ManagedSession } from '../records/types.js';
import type { SessionTrashed } from '../contract/sessions.js';

// Every session mutation flows through registry.updateSession — that's the
// one place this gets published from, so unlike pane-stream.ts there's
// nothing to deduplicate or share: the "poll" already happened (it's
// whatever caused the update), this just fans the result out to whoever is
// listening for this session id.
// `restored`: taken back out of the trash (an update a list that saw the
// session deleted must not ignore). `trashed`: the delete moved it to the
// trash (not away for good), and why its tmux ended. The events carry the stored record: what
// a client sees of it is made at the HTTP edge (routes/events.ts,
// publicSessionOf), not here or in the store.
export type SessionEvent =
  | { type: 'update'; session: ManagedSession }
  | { type: 'restored'; session: ManagedSession }
  | { type: 'deleted'; trashed?: SessionTrashed };

const listeners = new Map<string, Set<(event: SessionEvent) => void>>();
// Listeners to every session's events (notifications/index.ts), not just one.
const observers = new Set<(sessionId: string, event: SessionEvent) => void>();

export function observeAll(observer: (sessionId: string, event: SessionEvent) => void): () => void {
  observers.add(observer);
  return () => observers.delete(observer);
}

export function subscribe(sessionId: string, listener: (event: SessionEvent) => void): () => void {
  let set = listeners.get(sessionId);
  if (!set) {
    set = new Set();
    listeners.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(sessionId);
  };
}

export function publish(sessionId: string, event: SessionEvent): void {
  for (const observer of observers) observer(sessionId, event);
  const set = listeners.get(sessionId);
  if (!set) return;
  for (const listener of set) listener(event);
}
