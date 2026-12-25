import { isClosing } from '../sync/closing.js';
import { t } from '../i18n/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import * as registry from '../registry/index.js';
import * as multiplexer from '../multiplexer/index.js';
import { recordSessionEvent } from '../records/session-events.js';
import { activeConversation } from '../sync/binding.js';
import { captureExitScreen } from '../sync/exitScreen.js';
import { trackerFor } from '../sync/tracker.js';
import { applyRuntimeLeftReady } from '../sync/turnEffects.js';
import { untakenSends } from '../sync/untakenSends.js';
import { settleOutgoingSends } from './settle-sends.js';

// Cross-checks against tmux's own idea of what's running in the pane
// (#{pane_current_command} — see multiplexer/tmux/panes.ts's own comment on the caveats),
// not just our internal bookkeeping (session.provider/status), which is
// set once at launch and never otherwise re-verified. If the CLI exited
// (crashed, or the user exited it directly in the terminal) the pane
// silently reverts to a plain shell — nothing about our own state would
// ever notice that on its own, and a session stuck believing a CLI is
// still there when it isn't would just wait forever for a reply that can
// never come.
export async function checkProviderStillAlive(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  if (!session || !session.provider || session.status === 'dead' || session.clearPending) return;
  // The app is closing this tmux: its CLI exiting is part of that.
  if (isClosing(session.id)) return;

  // Legacy records without an active conversation fall back to the
  // session's own binding inside recordedRuntime.
  const runtime = recordedRuntime(session, activeConversation(session));
  if (!runtime) return;
  const liveness = await multiplexer.sessionLiveness(session.tmuxName, runtime.processIdentity);
  if (liveness === 'unknown') return; // unknown is deliberately non-destructive; reconcile owns missing panes
  if (liveness === 'alive') {
    // Legacy migrations deliberately leave history unbound. Once the existing
    // runtime is positively observed, attach an empty segment for future
    // polling/sending without attributing legacy turns to this transcript.
    if (!session.activeConversationId) await registry.attachRuntimeRecoveryConversation(session.id);
    return;
  }

  // End only the active conversation; earlier segments and turns remain.
  trackerFor(session.id).waiting = undefined;
  // Before anything is launched into the pane and clears it.
  const screen = await captureExitScreen(session.tmuxName);
  // What the CLI never took in stays with the user, said at once.
  await settleOutgoingSends(session.id);
  const last = (await registry.getSession(session.id)) ?? session;
  const leaving = activeConversation(last);
  const untaken = leaving ? untakenSends(last, leaving, t('session.sync.quitBeforeTaking'), new Date().toISOString()) : null;
  const ended = await registry.endActiveConversation(session.id, 'cli_exit', screen, untaken);
  if (ended) {
    await applyRuntimeLeftReady(ended);
    await recordSessionEvent({ sessionId: session.id, action: 'cli_exited', result: 'ended', source: 'reconcile', detail: { provider: session.provider, ...(untaken ? { untakenChars: untaken.queuedSend.text.length } : {}) } });
  }
}
