import { statSync } from 'node:fs';
import { repoInfo } from '../git/repo-reader.js';
import type { ManagedSession } from '../records/types.js';
import { recordTurnSnapshot } from './snapshots.js';

// What each turn of the AI and the whole conversation changed in its
// checkout (docs/plans/files-and-start.md 設計 3 and 9, 步驟 1): the
// side bar's change scopes 第 N 輪 and 這段對話. Kept by the host, not
// the app, so they outlast an app restart, a branch switch and another
// device: as a turn starts, the conversation's checkout is snapshotted as
// a commit (snapshots.ts) and kept under refs/hestia/turns/; a turn's
// changes are its snapshot against the next turn's (or the work tree
// now), the conversation's its first snapshot against now (scopes.ts).
// Anyone's edits in that checkout in between count, and the commits
// written there; what HEAD took in from elsewhere (a pull, the host's auto
// deploy) doesn't (outside.ts). The app says what each scope compares
// against. A folder that isn't a git work tree gets none.
//
//   snapshots.ts  the snapshot, its ref, pruning (numbers in tuning.ts)
//   scopes.ts     the scopes of one conversation, for the route
//   outside.ts    HEAD's moves brought in from elsewhere, taken out
//
// Wired in: sync/turnEffects.ts calls noteTurnStarted as a turn starts
// (the app's send, a message typed in the terminal, a turn found open);
// routes/repo.ts GET /projects/:id/repo/change-scopes (capability
// repo_change_scopes, contract/repo.ts RepoChangeScopes). Removing it:
// drop those two and the capability; the refs left in repos are harmless
// (`git for-each-ref refs/hestia/turns/ --format='delete %(refname)' |
// git update-ref --stdin` clears them).

const queues = new Map<string, Promise<unknown>>();

/** The folder a session's CLI works in: the checkout it was last seen in, else where it started. */
function checkoutOf(session: Pick<ManagedSession, 'cwd' | 'workspace'>): string {
  return session.workspace?.root ?? session.cwd;
}

async function snapshot(folder: string, conversationId: string, messageAt: string | null): Promise<void> {
  // A folder gone (git would fail as if it weren't installed): nothing to take.
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
  const info = await repoInfo(folder);
  if (!info) return;
  await recordTurnSnapshot(info.toplevel, conversationId, messageAt);
}

/**
 * A turn of `conversationId` started now: snapshots its checkout in the
 * background, one conversation's turns in order. Never throws; a failure
 * is logged with its code and the turn simply isn't listed.
 */
export function noteTurnStarted(session: Pick<ManagedSession, 'cwd' | 'workspace'>, conversationId: string, messageAt: string | null): Promise<void> {
  const folder = checkoutOf(session);
  const previous = queues.get(conversationId) ?? Promise.resolve();
  const next = previous.then(() => snapshot(folder, conversationId, messageAt)).catch((error: unknown) => {
    console.error(`[turn-changes] turn_snapshot_failed conversation=${conversationId}`, error);
  });
  queues.set(conversationId, next);
  void next.finally(() => {
    if (queues.get(conversationId) === next) queues.delete(conversationId);
  });
  return next;
}
