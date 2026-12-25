import { recordedRuntime } from '../runtimes/resolve.js';
import * as registry from '../registry/index.js';
import { activeTurnPhase } from '../records/types.js';
import { recordSessionEvent } from '../records/session-events.js';
import type { Msg } from '../providers/msg.js';
import { deliveryRulesOf, tracksSend } from '../providers/delivery-rules.js';
import { emitSignal, sendFacts, sendStageChanges } from '../signals/index.js';
import { activeConversation, resolvedBinding } from '../sync/binding.js';
import { isBangCommand, reconcileSends, sendTracking, sendTransitions } from '../sync/delivery.js';
import { readFingerprint, sameFingerprint, trackerFor } from '../sync/tracker.js';
import { applyUnconfirmedSends } from '../sync/turnEffects.js';

// Whether each message the app sent reached its CLI, from the transcript and
// the pane; for every phase, and even before a transcript exists.
export async function settleOutgoingSends(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  const conversation = session && activeConversation(session);
  const sends = conversation?.unconfirmedSends;
  if (!session || !conversation || !sends?.length) return;
  // Only a positively bound transcript may confirm a send. Without one there
  // is no delivery evidence at all, which after the timeout is itself the
  // signal (a CLI whose transcript appears only after its first prompt).
  const tracker = trackerFor(session.id);
  // A tool approval is the same turn, still going: a send queued behind it
  // waits as long as the user does.
  const phase = activeTurnPhase(session);
  const replyGoing = phase === 'replying' || phase === 'awaiting_approval';
  if (replyGoing) tracker.lastReplyingAt = Date.now();
  const binding = resolvedBinding(session);
  // A transcript that exists but can't be attributed (ambiguous, legacy) is
  // not "no evidence": the user is told that instead, never "undelivered".
  if (!binding && conversation.transcript.state !== 'pending' && conversation.transcript.state !== 'not_found') return;
  // How this CLI's sends show up (TranscriptAdapter.delivery), and the
  // pane seen busy since as evidence.
  const rules = deliveryRulesOf(binding?.adapter ?? recordedRuntime(session, conversation));
  const tracking = { ...sendTracking(rules), ...(tracker.lastPaneBusyAt !== undefined ? { paneBusyAt: tracker.lastPaneBusyAt } : {}) };
  let messages: Msg[] | null = null;
  let turnStarts: string[] = [];
  if (binding) {
    // Flagged-only lists are re-read only when the transcript changes, so an
    // unanswered flag does not cost a full parse every poll.
    const fingerprint = await readFingerprint(binding.file);
    // ...unless a flag on a queued send may now come off, or a stale
    // unrecorded `!` command needs to be dropped (reconcileSends).
    const hasDroppableBang = rules.bangUnrecorded && sends.some((send) => !send.cancelled && isBangCommand(send.text));
    // ...or the pane was seen busy since a flagged send, within the grace.
    const paneBusyAt = tracking.paneBusyAt;
    const paneEvidence = paneBusyAt !== undefined && Date.now() - paneBusyAt < rules.graceMs
      && sends.some((send) => send.flagged && !send.cancelled && paneBusyAt >= Date.parse(send.at));
    const onlyFlagged = sends.every((send) => send.flagged) && !(replyGoing && sends.some((send) => send.midReply)) && !hasDroppableBang && !paneEvidence;
    if (onlyFlagged && fingerprint && tracker.deliveryFingerprint && sameFingerprint(tracker.deliveryFingerprint, fingerprint)) return;
    tracker.deliveryFingerprint = fingerprint ?? undefined;
    // A send made while a reply was still being written can be taken into
    // that turn as a follow-up instead of becoming a user message; it was
    // delivered all the same.
    const [userMessages, followUps, starts] = await Promise.all([
      binding.adapter.parseMessages(binding.file),
      binding.adapter.parseFollowUps?.(binding.file) ?? Promise.resolve([]),
      binding.adapter.parseTurnStarts?.(binding.file) ?? Promise.resolve([]),
    ]);
    messages = [...userMessages, ...followUps];
    turnStarts = starts;
  }
  const next = reconcileSends(sends, messages, Date.now(), tracker.lastReplyingAt, turnStarts, tracking);
  if (!next) return;
  await applyUnconfirmedSends(session, conversation, next, tracksSend(rules, conversation.lastUserMessageText ?? '') ? 'confirmed' : null);
  for (const change of sendStageChanges(sends, next, rules.bangUnrecorded)) {
    emitSignal(() => ({
      type: 'send', stage: change.stage, at: new Date().toISOString(), sessionId: session.id, conversationId: conversation.id,
      runtimeId: recordedRuntime(session, conversation)?.runtimeId ?? null, sentAt: change.send.at, ...sendFacts(change.send.text),
      ...(change.send.midReply ? { midReply: true } : {}), ...(rules.bangUnrecorded ? { unrecordedBang: true } : {}),
    }));
  }
  // Flagged, received and late confirmations are kept, so a false "possibly
  // undelivered" can be traced (and counted) without the transcript.
  for (const transition of sendTransitions(sends, next, tracking)) {
    const { send } = transition;
    const detail: Record<string, unknown> = {
      sentAt: send.at,
      preview: send.text.slice(0, 40),
      ...(send.midReply ? { midReply: true } : {}),
      ...(transition.kind === 'received' ? { receivedAt: send.receivedAt, wasFlagged: transition.wasFlagged } : {}),
      ...(transition.kind === 'confirmed' ? { afterMs: Date.now() - Date.parse(send.at), wasFlagged: send.flagged, received: !!send.receivedAt } : {}),
    };
    await recordSessionEvent({ sessionId: session.id, action: `send_${transition.kind}`, result: 'ok', source: 'reconcile', detail });
  }
}
