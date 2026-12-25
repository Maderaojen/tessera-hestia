import { isClosing } from '../sync/closing.js';
import * as registry from '../registry/index.js';
import * as multiplexer from '../multiplexer/index.js';
import { activeTurnPhase, deriveSessionActivity, inTransition, type ManagedSession } from '../records/types.js';
import { activeConversation } from '../sync/binding.js';
import { trackerFor } from '../sync/tracker.js';
import { isViewed } from '../push/index.js';
import { watching as paneStreamWatching } from '../streams/pane-stream.js';

// Each session's pane's last output (tmux's window activity, whole
// seconds) as the last pass ended, to tell whether it printed since.
const lastActivity = new Map<string, number | null>();

/**
 * What this pass found (Q-T1268): how many live sessions had something
 * going (busySession), were shown in a chat on a screen, or were open in a
 * terminal view; and whether it found nothing going at all (the idle
 * backoff, host-load/poll-cadence.ts): every session settled
 * (not busySession, nor viewed) and no pane printed since the pass before. Read from the
 * pass's one list-panes, so it costs no process of its own. A pane tmux
 * says nothing of counts as going: when unsure, keep the pace.
 */
export type PassActivity = { quiet: boolean; busy: number; viewed: number; terminalViews: number };
export async function passActivity(): Promise<PassActivity> {
  const sessions = await registry.listSessions();
  const found: PassActivity = { quiet: true, busy: 0, viewed: 0, terminalViews: 0 };
  const seen = new Set<string>();
  for (const session of sessions) {
    if (session.status === 'dead') continue;
    seen.add(session.id);
    const activity = await multiplexer.screenActivity(session.tmuxName).catch(() => null);
    const before = lastActivity.get(session.id);
    lastActivity.set(session.id, activity);
    const busy = busySession(session);
    const viewed = isViewed(session.id);
    const watched = paneStreamWatching(session.tmuxName);
    if (busy) found.busy += 1;
    if (viewed) found.viewed += 1;
    if (watched) found.terminalViews += 1;
    if (activity === null || before !== activity || busy || viewed || watched) found.quiet = false;
  }
  for (const id of lastActivity.keys()) if (!seen.has(id)) lastActivity.delete(id);
  return found;
}

/**
 * Something the poller follows closely is going on in the session: a turn,
 * launch, /clear, resume, unconfirmed send, prompt or background turn, a
 * transcript change still settling, or the app closing it. Whether a
 * screen shows it (its chat in front of someone, push/index.ts isViewed, or its
 * terminal view, streams/pane-stream.ts watching) and its pane printing are
 * checked apart (passActivity).
 */
function busySession(session: ManagedSession): boolean {
  const activity = deriveSessionActivity(session);
  if (activity !== 'idle' && activity !== 'not_started') return true;
  if (activeTurnPhase(session) !== 'idle') return true;
  if (inTransition(session) || session.pendingInteraction || session.startupPrompt || session.backgroundTurn || session.queuedSend) return true;
  if (session.provider !== null && session.providerSessionId === null) return true;
  if (activeConversation(session)?.unconfirmedSends?.length) return true;
  if (isClosing(session.id)) return true;
  const ready = trackerFor(session.id).ready;
  return !!ready && !ready.checked;
}
