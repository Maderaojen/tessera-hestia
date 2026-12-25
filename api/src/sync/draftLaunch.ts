import * as projectStore from '../project-store/index.js';
import * as registry from '../registry/index.js';
import { recordSessionEvent, type SessionEventSource } from '../records/session-events.js';
import { forgetStartupObservation } from './startup.js';
import * as multiplexer from '../multiplexer/index.js';
import { isDraftSession } from '../session-end/policy.js';

// A session made by a create-and-launch (POST /sessions with `launch`,
// capability session_create_launch; docs/plans/launch-draft.md): the app's
// new-session page is only a draft until 啟動 is pressed, and the session
// that press makes exists for good only once its CLI is confirmed. Until
// then (`draftLaunch` on the record) a first launch that is cancelled,
// refused or judged failed discards the whole session — its tmux ended, its
// record dropped (not to the trash), its number given back where that is
// safe, a project made only for it dropped too — as if it had never been
// made; the app goes back to the draft with the user's choices. That a
// draft's end means a discard is session-end/policy.ts's; this carries one out.

/** Why a draft's session was discarded: the user cancelled its launch, or it failed (refused, or judged so). */
export type DraftDiscardReason = 'cancelled' | 'failed';
export type DraftDiscard = { reason: DraftDiscardReason; message: string | null };

// Kept a while after the record is gone, for a client that hears of it late
// (its event stream down, a poll's GET /sessions/:id): 404 launch_discarded.
const DISCARD_MEMORY_MS = 10 * 60_000;
const discarded = new Map<string, DraftDiscard & { at: number }>();

/** Why session `id` was discarded, while that is remembered. */
export function discardedDraft(id: string, now = Date.now()): DraftDiscard | null {
  const entry = discarded.get(id);
  if (!entry) return null;
  if (now - entry.at > DISCARD_MEMORY_MS) {
    discarded.delete(id);
    return null;
  }
  return { reason: entry.reason, message: entry.message };
}

function remember(id: string, discard: DraftDiscard, now: number): void {
  for (const [key, entry] of discarded) if (now - entry.at > DISCARD_MEMORY_MS) discarded.delete(key);
  discarded.set(id, { ...discard, at: now });
}

/**
 * Discards a draft's session (see above). A no-op (false) for a session
 * that isn't one — any more: its CLI was confirmed meanwhile — or is gone.
 * Never throws for the tmux or the project: the record is what decides.
 */
export async function discardDraftLaunch(id: string, discard: DraftDiscard, source: SessionEventSource = 'app'): Promise<boolean> {
  const session = await registry.getSessionRecord(id);
  if (!isDraftSession(session)) return false;
  // Before the record goes, so the stream's `deleted` can say why (routes/events.ts).
  const now = Date.now();
  remember(id, discard, now);
  const removed = await registry.discardDraftSession(id).catch((error: unknown) => {
    discarded.delete(id);
    throw error;
  });
  if (!removed) {
    discarded.delete(id);
    return false;
  }
  forgetStartupObservation(id);
  try {
    await multiplexer.closeSession(removed.tmuxName);
  } catch (error) {
    console.error(`[draft-launch] could not end the tmux of discarded session ${id}`, error);
  }
  const numberBack = removed.sessionNumber !== undefined && await projectStore.releaseSessionNumber(removed.projectId, removed.sessionNumber);
  const projectDropped = !!removed.draftLaunch?.createdProject && await discardProjectIfUnused(removed.projectId);
  await recordSessionEvent({
    sessionId: id, action: 'launch_discard', result: discard.reason, source,
    detail: { numberBack, projectDropped, ...(discard.message ? { message: discard.message } : {}) },
  });
  return true;
}

// A project made for the discarded session goes with it — unless anything
// came to it meanwhile: another session (the trash's too), a folder.
async function discardProjectIfUnused(projectId: string): Promise<boolean> {
  try {
    if ((await registry.listAllSessions()).some((session) => session.projectId === projectId)) return false;
    return await projectStore.discardProject(projectId);
  } catch (error) {
    console.error(`[draft-launch] could not drop project ${projectId}`, error);
    return false;
  }
}

export function __resetForTests(): void {
  discarded.clear();
}
