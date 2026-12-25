import * as registry from '../registry/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import { activeTurnPhase, type ConversationSegment, type ManagedSession } from '../records/types.js';
import { resetTurnWatch, trackerFor } from './tracker.js';
import { nextTurn, turnStateOf, type TurnEffect } from './turnMachine.js';
import { commitTurns, type TurnChanges } from './turns.js';
import { deliveryStatePatch, dismissSend, markCancelled, nextDeliveryState, recordSend, sendTracking, unconfirmedSendsUpdate, type OutgoingSend } from './delivery.js';
import type { DeliveryState } from '../contract/sessions.js';
import { deliveryRulesOf } from '../providers/delivery-rules.js';
import { noteTurnStarted } from '../turn-changes/index.js';
import { emitDeliveryState, emitSignal, sendFacts } from '../signals/index.js';

type SessionPatch = Partial<Omit<ManagedSession, 'conversations'>>;
// How many terminal-typed messages a conversation remembers, for marking them.
const TERMINAL_MESSAGES_KEPT = 200;
// How many pasted parts of the app's sends a conversation remembers.
const PASTED_TEXTS_KEPT = 200;
type ConversationPatch = Partial<Omit<ConversationSegment, 'id' | 'sequence'>>;

/**
 * Writes the conversation's tracked sends as `next` (unconfirmedSendsUpdate)
 * and tells the latest send's delivery state as it changed, with the
 * conversation's CLI: the one way the poll's reconcile and a dismissed send
 * move them. Returns the updated session (undefined: gone meanwhile).
 */
export async function applyUnconfirmedSends(
  session: ManagedSession,
  conversation: ConversationSegment,
  next: OutgoingSend[],
  gone: DeliveryState | null = null,
): Promise<ManagedSession | undefined> {
  const { patch, deliveryState } = unconfirmedSendsUpdate(conversation, next, new Date().toISOString(), gone);
  const updated = await registry.updateConversation(session.id, conversation.id, patch);
  emitDeliveryState(session, conversation.id, recordedRuntime(session, conversation)?.runtimeId ?? null, conversation.deliveryState, deliveryState);
  return updated;
}

// The one place nextTurn's effects reach the registry: all of them folded
// into a single write (so a single SSE update), or none when there are no
// effects. Returns the updated session, or `session` itself when nothing
// was written. `conversation` is the active one — just its id is enough
// unless turns are imported; without one, everything lands on the session.
export async function applyTurnEffects(
  session: ManagedSession,
  conversation: ConversationSegment | Pick<ConversationSegment, 'id'> | null,
  effects: TurnEffect[],
): Promise<ManagedSession | undefined> {
  if (effects.length === 0) return session;
  noteTurnStart(session, conversation, effects);
  const sessionPatch: SessionPatch = {};
  const conversationPatch: ConversationPatch = {};
  let imported: TurnChanges | null = null;

  for (const effect of effects) {
    switch (effect.kind) {
      // The one write of turnPhase besides the reset on entering 'ready'.
      case 'enter_phase':
        sessionPatch.turnPhase = effect.phase;
        sessionPatch.turnEndedBy = effect.phase === 'idle' ? effect.endedBy ?? null : null;
        // When the app ended a turn: one the transcript still shows open is
        // taken up again only if written after this (polling/idle-turn.ts).
        if (effect.phase === 'idle' && activeTurnPhase(session) !== 'idle') trackerFor(session.id).turnEndedAt = Date.now();
        break;
      case 'record_sent': {
        conversationPatch.lastUserMessageAt = effect.at;
        conversationPatch.lastUserMessageText = effect.text;
        conversationPatch.deliveryUnconfirmedText = null;
        if (effect.pastes) {
          const known = session.conversations?.find((candidate) => candidate.id === conversation?.id)?.pastedTexts ?? [];
          conversationPatch.pastedTexts = [...known, ...effect.pastes].slice(-PASTED_TEXTS_KEPT);
        }
        if (effect.fromTerminal) {
          const known = session.conversations?.find((candidate) => candidate.id === conversation?.id)?.terminalMessageAts ?? [];
          conversationPatch.terminalMessageAts = [...known.filter((at) => at !== effect.at), effect.at].slice(-TERMINAL_MESSAGES_KEPT);
        }
        // Earlier unconfirmed sends stay tracked; the next send never erases them.
        if (conversation) {
          const segment = session.conversations?.find((candidate) => candidate.id === conversation.id);
          const runtime = recordedRuntime(session, segment);
          // `session` is still the state from before this send.
          const midReply = activeTurnPhase(session) === 'replying';
          const rules = deliveryRulesOf(runtime);
          const tracked = recordSend(segment?.unconfirmedSends, effect.text, effect.at, midReply, sendTracking(rules));
          conversationPatch.unconfirmedSends = tracked;
          const deliveryState = nextDeliveryState(segment?.deliveryState, effect, tracked, effect.at);
          Object.assign(conversationPatch, deliveryStatePatch(segment?.deliveryState, deliveryState));
          emitDeliveryState(session, conversation.id, runtime?.runtimeId ?? null, segment?.deliveryState, deliveryState);
          emitSignal(() => ({
            type: 'send', stage: 'sent', at: new Date().toISOString(), sessionId: session.id, conversationId: conversation.id,
            runtimeId: runtime?.runtimeId ?? null, sentAt: effect.at, ...sendFacts(effect.text),
            tracked: tracked.some((send) => send.at === effect.at && send.text === effect.text),
            ...(midReply ? { midReply: true } : {}), ...(rules.bangUnrecorded ? { unrecordedBang: true } : {}),
            ...(effect.fromTerminal ? { fromTerminal: true } : {}),
          }));
        }
        break;
      }
      case 'record_cancelled': {
        if (!conversation) break;
        const tracked = session.conversations?.find((candidate) => candidate.id === conversation.id)?.unconfirmedSends;
        // The app's own send is offered back; one typed in the terminal
        // stays in the terminal and isn't tracked any more.
        conversationPatch.unconfirmedSends = effect.offer
          ? markCancelled(tracked, effect.text, effect.at)
          : dismissSend(tracked, effect.at) ?? [...(tracked ?? [])];
        conversationPatch.deliveryUnconfirmedText = null;
        const segment = session.conversations?.find((candidate) => candidate.id === conversation.id);
        if (segment) {
          const awaited = { text: segment.lastUserMessageText, at: segment.lastUserMessageAt };
          const deliveryState = nextDeliveryState(segment.deliveryState, awaited, conversationPatch.unconfirmedSends, new Date().toISOString());
          Object.assign(conversationPatch, deliveryStatePatch(segment.deliveryState, deliveryState));
          emitDeliveryState(session, conversation.id, recordedRuntime(session, segment)?.runtimeId ?? null, segment.deliveryState, deliveryState);
        }
        break;
      }
      case 'import_turns':
        imported = effect.changes;
        break;
      // Written on both sides: the session mirrors its active conversation
      // anyway, and a session with no active conversation still has one.
      case 'set_pending':
        conversationPatch.pendingInteraction = effect.interaction;
        sessionPatch.pendingInteraction = effect.interaction;
        emitSignal(() => ({
          type: 'interaction', at: new Date().toISOString(), sessionId: session.id, conversationId: conversation?.id ?? null,
          kind: effect.interaction.kind, promptId: effect.interaction.toolUseId, unrecognized: !!effect.interaction.unrecognized,
        }));
        break;
      case 'clear_pending':
        conversationPatch.pendingInteraction = null;
        sessionPatch.pendingInteraction = null;
        emitSignal(() => ({
          type: 'interaction', at: new Date().toISOString(), sessionId: session.id, conversationId: conversation?.id ?? null,
          kind: null, promptId: null, unrecognized: false,
        }));
        break;
      case 'set_stuck_hint':
        sessionPatch.stuckSince = new Date().toISOString();
        break;
      case 'clear_stuck_hint':
        sessionPatch.stuckSince = null;
        break;
      case 'clear_last_error':
        sessionPatch.lastError = null;
        sessionPatch.stuckSince = null;
        break;
      case 'set_pane_activity':
        sessionPatch.paneActivity = effect.value;
        break;
      case 'restart_turn_watch':
        resetTurnWatch(session.id);
        break;
      case 'note_cli_turn_end':
        sessionPatch.cliTurnEndedAt = effect.at;
        break;
    }
  }

  // commitTurns writes only the turns on the conversation side; nextTurn
  // never pairs an import with another conversation field.
  const touchesConversation = Object.keys(conversationPatch).length > 0;
  if (imported) {
    if (!conversation || !('turns' in conversation)) throw new Error('importing turns needs the active conversation');
    if (touchesConversation) throw new Error('an import cannot carry other conversation fields');
    return commitTurns(session, conversation, imported, sessionPatch);
  }
  if (!touchesConversation) return registry.updateSession(session.id, sessionPatch);
  if (conversation) return registry.updateConversation(session.id, conversation.id, conversationPatch, sessionPatch);
  // The session-level copies share the conversation fields' names.
  return registry.updateSession(session.id, { ...conversationPatch, ...sessionPatch });
}

// A turn starts when the phase goes to replying from anything but a turn
// going (a send queued mid-reply is the same turn): the checkout's
// snapshot for the turn changes is taken now, in the background.
function noteTurnStart(session: ManagedSession, conversation: Pick<ConversationSegment, 'id'> | null, effects: TurnEffect[]): void {
  const prior = activeTurnPhase(session);
  if (prior === 'replying' || prior === 'awaiting_approval') return;
  if (!effects.some((effect) => effect.kind === 'enter_phase' && effect.phase === 'replying')) return;
  const conversationId = conversation?.id ?? session.activeConversationId;
  if (!conversationId) return;
  const sent = effects.find((effect) => effect.kind === 'record_sent');
  void noteTurnStarted(session, conversationId, sent?.kind === 'record_sent' ? sent.at : null);
}

// The CLI runtime just left 'ready' (the CLI exited, its tmux is gone, a
// /clear or conversation switch began): clears what the ended turn left
// behind (a pending prompt, the stuck hint, the pane reading). `session` is
// the record after the lifecycle write. Nothing is written when there is
// nothing to clear.
export async function applyRuntimeLeftReady(session: ManagedSession): Promise<ManagedSession | undefined> {
  const { effects } = nextTurn(turnStateOf(session), { type: 'runtime_left_ready' });
  return applyTurnEffects(session, session.activeConversationId ? { id: session.activeConversationId } : null, effects);
}
