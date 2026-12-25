import type { TranscriptAdapter } from '../providers/types.js';
import * as registry from '../registry/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import { emitSignal, paneSample } from '../signals/index.js';
import { activeTurnPhase, type PendingInteraction } from '../records/types.js';
import { activeConversation, ensureBinding } from './binding.js';
import { pendingFromPane, pendingFromUnrecognizedPane } from './interaction.js';
import { captureForReplyPoll } from './paneScroll.js';
import { applyTurnEffects } from './turnEffects.js';
import { nextTurn, turnStateOf } from './turnMachine.js';

/**
 * What the CLI is blocked on right now, if anything. The transcript's
 * unanswered tool_use is confirmed against the pane where it can be read
 * (an unresolved tool_use is also exactly what an approved, or auto-mode,
 * tool looks like while it runs; if the pane can't be read, the transcript's
 * answer stands rather than risk hiding a real prompt). Where the adapter
 * can read the prompt itself off the pane, that reading is attached — and
 * stands on its own, since a CLI may write nothing while a prompt waits
 * (Claude Code 2.1.284, docs/reference/human-in-the-loop.md).
 */
export async function findPending(
  adapter: TranscriptAdapter,
  sessionFile: string,
  readPane: () => Promise<string | null>,
  at?: { sessionId: string; conversationId: string },
): Promise<PendingInteraction | null> {
  const pendingResult = await adapter.findPendingInteraction(sessionFile);
  const fromTranscript = pendingResult.status === 'supported' ? pendingResult.value : null;
  let pending = fromTranscript;
  if (pending && adapter.paneShowsPermissionPrompt) {
    const pane = await readPane();
    if (pane !== null && !adapter.paneShowsPermissionPrompt(pane)) pending = null;
  }
  if (adapter.readPaneInteraction) {
    const pane = await readPane();
    const onScreen = pane === null ? null : adapter.readPaneInteraction(pane);
    if (onScreen) return pendingFromPane(onScreen, pending);
  }
  // Waiting on something no reading knows: said so, rather than left to the
  // stuck hint 30 seconds later (and a message typed meanwhile is held back,
  // since its Enter would pick whatever is under the cursor).
  if (adapter.paneShowsUnrecognizedPrompt) {
    const pane = await readPane();
    if (pane !== null && adapter.paneShowsUnrecognizedPrompt(pane)) {
      const unrecognized = pendingFromUnrecognizedPane(pane, fromTranscript);
      // What it looked like, for the notice log (signals/): the same reading, once more with its sample.
      if (at) {
        emitSignal(() => ({
          type: 'interaction', at: new Date().toISOString(), sessionId: at.sessionId, conversationId: at.conversationId,
          kind: unrecognized.kind, promptId: unrecognized.toolUseId, unrecognized: true, sample: paneSample(pane),
        }));
      }
      return unrecognized;
    }
  }
  return pending;
}

/**
 * Re-reads what the CLI is blocked on right after the app answered part of
 * it (sync/interaction.ts), so the next question, or the reply, shows
 * without waiting for the next poll.
 */
export async function refreshPendingInteraction(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  const phase = session ? activeTurnPhase(session) : null;
  if (!session || (phase !== 'replying' && phase !== 'awaiting_approval')) return;
  const bound = await ensureBinding(session, { withoutSessionId: true });
  if (!bound) return;
  const { conversation, adapter, file } = bound.binding;
  const runtime = recordedRuntime(session, activeConversation(session));
  let capture: Promise<string | null> | undefined;
  const pending = await findPending(adapter, file, () => (capture ??= captureForReplyPoll(session.tmuxName, runtime).then(({ screen }) => screen, () => null)), { sessionId: session.id, conversationId: conversation.id });
  const event = pending ? { type: 'permission_prompt' as const, interaction: pending } : { type: 'prompt_gone' as const };
  await applyTurnEffects(session, conversation, nextTurn(turnStateOf(session), event).effects);
}
