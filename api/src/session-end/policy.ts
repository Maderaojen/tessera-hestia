import type { SessionEndedBy } from '../contract/sessions.js';
import { isTerminalSession } from '../terminal/session.js';
import type { ManagedSession } from '../records/types.js';

// What follows when a session ends, by its kind: the one place that decides it. Pure:
// the callers carry it out — services/sessions.ts (a tmux found gone, the
// app's delete), services/transitions.ts and sync/transitionReconciler.ts
// (a first launch cancelled or failed), routes/sessions.ts (one refused
// at once). Kept out of services/ and sync/ so both can ask it without
// importing each other.
//
// - A create-and-launch's session still waiting on its first CLI (a draft,
//   sync/draftLaunch.ts) never became one: however it ends, discarded.
// - A terminal session whose own shell exited ('exit': its tmux server
//   still running) is done: to the trash, from where it can be restored.
// - Anything else is kept, listed as ended: a conversation has its
//   history; a terminal session that ended unexpectedly ('lost', or not
//   known) is reopened or deleted by the user; the app's own close keeps
//   it on purpose ('app') — 關閉此 tmux, and the closes of a branch line's
//   or a delegate's session (spawn/session.ts closeSession: 收掉, 清理, a
//   stuck start's relaunch), which go through the same close
//   (services/sessions.ts closeSession) and so through here; their
//   worktree is the fork's or the delegation's own to remove.
// - The app's delete moves it to the trash.

/** How a session ended: its tmux (and why), its first launch (cancelled, refused or failed), or the app's delete. */
export type SessionEnd =
  | { what: 'tmux'; endedBy: SessionEndedBy | null }
  | { what: 'first_launch' }
  | { what: 'delete' };

/** What follows: dropped as if never made, moved to the trash, or kept as it is. */
export type AfterSessionEnd = 'discard' | 'trash' | 'keep';

type PolicyFields = Pick<ManagedSession, 'draftLaunch' | 'conversations' | 'sessionKind'>;

/** Whether this record is a draft's session still (its first launch not confirmed). */
export function isDraftSession(session: Pick<ManagedSession, 'draftLaunch' | 'conversations'> | undefined): boolean {
  return !!session?.draftLaunch && (session.conversations?.length ?? 0) === 0;
}

export function afterSessionEnd(session: PolicyFields, end: SessionEnd): AfterSessionEnd {
  if (isDraftSession(session)) return 'discard';
  if (end.what === 'delete') return 'trash';
  if (end.what === 'tmux' && end.endedBy === 'exit' && isTerminalSession(session)) return 'trash';
  return 'keep';
}
