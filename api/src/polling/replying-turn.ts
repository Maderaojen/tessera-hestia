import { PANE_IDLE_FINALIZE_MS, PANE_IDLE_FINALIZE_QUIET_MS, STABLE_POLLS_BEFORE_FINAL } from '../config.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import * as registry from '../registry/index.js';
import type { TranscriptAdapter } from '../providers/types.js';
import { deliveryRulesOf, runsLocally } from '../providers/delivery-rules.js';
import { activeTurnPhase, type ConversationSegment, type PaneActivity } from '../records/types.js';
import { recordSessionEvent } from '../records/session-events.js';
import { currentTurnView } from '../cli-events/index.js';
import { activeConversation, ensureBinding, establishTurnBaseline, followMovedTranscript, followTranscriptContinuation, resolvedBinding } from '../sync/binding.js';
import { noticeCancelledWhileReplying } from '../sync/cancelledSend.js';
import { noteHeldElsewhere } from '../sync/heldElsewhere.js';
import { captureForReplyPoll } from '../sync/paneScroll.js';
import { findPending } from '../sync/pendingInteraction.js';
import { clearReplyDraft, endReplyDraft, noteReplyDraft, noteTranscriptWritten, readReplyDraft } from '../sync/replyDraft.js';
import { withSessionLock } from '../sync/sessionLock.js';
import { readFingerprint, sameFingerprint, trackerFor } from '../sync/tracker.js';
import { applyTurnEffects } from '../sync/turnEffects.js';
import { hasTurnChanges, nextTurn, turnStateOf, type TurnState } from '../sync/turnMachine.js';
import { awaitedLocalCommandEnded, awaitedSendStillComing, awaitedSlashCommand, awaitedTurnLanded, awaitedWasCompactionSummary, readTurnChanges, turnStartedSinceSend } from '../sync/turns.js';
import { followTypedClear } from '../sync/typedClear.js';
import { followTypedResume } from '../sync/typedResume.js';

// One look at a session whose turn is going (replying, or waiting on an
// approval): what its transcript, its pane and its CLI's hook say of the turn,
// until it is over. Whoever calls pollOne holds the session's lock.
export async function pollOne(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  const phase = session ? activeTurnPhase(session) : null;
  if (!session || (phase !== 'replying' && phase !== 'awaiting_approval')) return;
  await noteHeldElsewhere(session).catch(() => {});
  if (await followTypedClear(session, activeConversation(session))) return;
  if (await followTypedResume(session, activeConversation(session))) return;
  const bound = await ensureBinding(session, { withoutSessionId: true });
  if (!bound) return;
  const { binding } = bound;
  const { conversation, adapter, file: sessionFile } = binding;
  if (await followMovedTranscript(binding) || await followTranscriptContinuation(binding)) return;
  const tracker = trackerFor(session.id);
  // Updated as this poll's own transitions land; the rest of the snapshot is
  // what the poll started from.
  let turn: TurnState = turnStateOf(session);
  if (await establishTurnBaseline(binding)) return;

  // The CLI's own word on this turn (cli-events/):
  // its end ends the turn whatever the transcript and the pane show (the
  // transcript lags, the last lines of a long reply come after the end);
  // while it says the turn is going, the pane can't end it (below).
  const lifecycle = await currentTurnView(session, conversation);
  if (lifecycle?.ended) {
    const changes = await readTurnChanges(binding);
    endReplyDraft(session.id);
    await applyTurnEffects(session, conversation, nextTurn(turn, { type: 'cli_turn_ended', at: lifecycle.ended.at, changes }).effects);
    return;
  }

  // At most one capture per poll, shared by every pane read below. A view
  // scrolled back from someone's own terminal stays put while the CLI's input
  // box is at its bottom (sync/paneScroll.ts); what is above the box is
  // then history, so it says nothing about busy or idle.
  const runtime = recordedRuntime(session, activeConversation(session));
  let paneCapture: Promise<{ screen: string; scrolledBack: boolean } | null> | undefined;
  const capture = () => (paneCapture ??= captureForReplyPoll(session.tmuxName, runtime).catch(() => null));
  const readPane = async () => (await capture())?.screen ?? null;

  // A pending decision takes priority over the stability/turn logic below —
  // it's definitive, so there's no need to wait for the file to go quiet
  // first.
  const pending = await findPending(adapter, sessionFile, readPane, { sessionId: session.id, conversationId: conversation.id });
  if (pending) {
    clearReplyDraft(session.id);
    // nextTurn only writes (and publishes) when the pending tool_use is a
    // different one — see its permission_prompt case.
    const { effects } = nextTurn(turn, { type: 'permission_prompt', interaction: pending });
    await applyTurnEffects(session, conversation, effects);
    return;
  }

  // No pending interaction — either there never was one, or a key/text
  // just resolved it (a tool_result finally showed up). Either way, fall
  // through to the normal stability/turn-completion tracking below exactly
  // as if this were a plain replying session.
  const promptGone = nextTurn(turn, { type: 'prompt_gone' });
  await applyTurnEffects(session, conversation, promptGone.effects);
  turn = { ...turn, phase: promptGone.phase, pendingToolUseId: promptGone.effects.length > 0 ? null : turn.pendingToolUseId };

  // What the CLI itself looks like right now, sampled on every replying
  // poll. It drives the terminal button's activity indicator (via the
  // derived `activity`) and the pane-idle safety net at the end of this
  // function. Written only when it changes: every write publishes an SSE
  // update, and an identical one every 800ms would just be noise.
  const paneActivity = adapter.paneShowsBusy && !(await capture())?.scrolledBack ? observePane(adapter, await readPane()) : 'unknown';
  if (paneActivity === 'busy') tracker.lastPaneBusyAt = Date.now();
  // The reply being written, from the same capture, for the chat to show
  // before the transcript has it (sync/replyDraft.ts).
  // No capture for a runtime that can't read one.
  const captured = runtime?.replyDraft ? await capture() : null;
  noteReplyDraft(session.id, readReplyDraft(runtime, captured?.screen ?? null, captured?.scrolledBack ?? false));
  const paneObserved = nextTurn(turn, { type: 'pane_observed', activity: paneActivity });
  await applyTurnEffects(session, conversation, paneObserved.effects);
  if (paneObserved.effects.length > 0) turn = { ...turn, paneActivity };
  // Idle at its box with no reply written: an Esc from the terminal or the
  // control keys may have taken the send back (sync/cancelledSend.ts).
  if (paneActivity === 'idle' && phase === 'replying'
    && await noticeCancelledWhileReplying(session, conversation, runtime, () => adapter.parseMessages(sessionFile))) {
    endReplyDraft(session.id);
    return;
  }
  if (paneActivity === 'idle') {
    tracker.paneIdleSince ??= Date.now();
  } else {
    tracker.paneIdleSince = undefined;
  }
  // A local command the CLI runs itself may leave nothing in the transcript
  // (Codex 0.167.0's /status or /permissions; Agy 1.5.23's `!` shell commands
  // and local `/` panels): where the transcript shows the CLI started no turn
  // for it, the CLI sitting at its input box is the command done (see below).
  if (await localCommandAtInputBox(conversation, adapter, sessionFile, runtime, capture)) {
    tracker.localCommandReadySince ??= Date.now();
  } else {
    tracker.localCommandReadySince = undefined;
  }

  // Whether each app send reached the CLI is settled separately, for every
  // phase and even before a transcript exists (settleOutgoingSends).

  const fingerprint = await readFingerprint(sessionFile);
  if (!fingerprint) return; // file momentarily unreadable — try next tick

  const prev = tracker.waiting;
  const unchanged = !!prev && sameFingerprint(prev.fingerprint, fingerprint);
  const stableCount = prev && unchanged ? prev.stableCount + 1 : 1;
  const changedAt = prev && unchanged ? prev.changedAt : Date.now();
  tracker.waiting = { fingerprint, stableCount, changedAt };

  // Can't confirm this the way findPendingInteraction confirms a tool
  // prompt (nothing gets written to the transcript while e.g. a /status
  // panel is open — see docs/reference/human-in-the-loop.md), so this only ever sets
  // a hint, never changes the turn phase, and never overwrites a different hint
  // already shown. Measured from the transcript's last change (or the send,
  // whichever is later), not from the send alone: a long reply that keeps
  // writing isn't stuck. A CLI whose pane says it's busy (thinking, or a
  // slow tool that writes nothing until it finishes) isn't either. Wall
  // clock, not poll count, so it stays meaningful regardless of how fast
  // POLL_INTERVAL_MS is tuned.
  const quietSince = Math.max(changedAt, Date.parse(session.lastUserMessageAt ?? '') || 0, tracker.lastControlKeyAt ?? 0);
  await applyTurnEffects(session, conversation, nextTurn(turn, {
    type: 'transcript_watch', changed: !unchanged, quietMs: Date.now() - quietSince, paneActivity,
  }).effects);

  if (stableCount < STABLE_POLLS_BEFORE_FINAL) return;

  // File-quiescence alone can't distinguish "actually done" from "still
  // mid-turn, just between two tool calls" (a slow tool, or the model
  // thinking, can easily leave the transcript unchanged for longer than
  // STABLE_POLLS_BEFORE_FINAL's window) — ask the adapter's own structural
  // signal too. Without this, a turn gets finalized on whatever partial
  // assistant text happened to be written so far, the turn flips to
  // idle, and nothing generated after that point is ever polled again
  // (see index.ts tickSessions: only replying /
  // awaiting_approval turns get polled this way).
  const completion = await adapter.isTurnComplete(sessionFile);
  // Unknown/unsupported means there is no structural completion assertion;
  // the separately established file-quiescence heuristic remains the only
  // signal for these providers. Never convert the capability result to `true`.
  const turnComplete = completion.status === 'supported' ? completion.value : null;
  // Safety net for a transcript whose shape never says "done" — a tool
  // interrupted before its tool_result was written leaves a dangling
  // tool_use forever, and without this the session would sit in replying
  // with the chat never updating again. The pane can settle it: quiet
  // transcript plus the CLI back at its input box, not busy and not on a
  // permission prompt, continuously for PANE_IDLE_FINALIZE_MS. Needs a
  // verified idle reading; without one the transcript stays the only
  // authority.
  const idleSince = tracker.paneIdleSince;
  const paneIdleLongEnough = !lifecycle?.openNow && !!adapter.paneShowsIdle && idleSince !== undefined && Date.now() - idleSince >= PANE_IDLE_FINALIZE_MS
    && Date.now() - changedAt >= PANE_IDLE_FINALIZE_QUIET_MS;

  // Imported either way: an unfinished turn shows what it has so far and
  // keeps replying; a finished one (or the pane safety net) also unlocks,
  // once the reply being waited on has landed (nextTurn).
  const changes = await readTurnChanges(binding);
  if (hasTurnChanges(changes)) noteTranscriptWritten(session.id);
  // A turn opened on the CLI's own compaction summary has nothing to wait for,
  // nor one of a slash command the CLI ran itself, once it is done: by the
  // transcript's word, or (one that writes none) the CLI back at its input
  // box for PANE_IDLE_FINALIZE_MS with no turn started.
  // A message sent while the reply was being written waits in the CLI's
  // queue until that reply is over: the reply landing then is not its own.
  const localCommandReadySince = tracker.localCommandReadySince;
  const awaitedLanded = awaitedWasCompactionSummary(conversation, await adapter.parseCompactionSummaryTimes?.(sessionFile) ?? [])
    || (awaitedSlashCommand(conversation) !== null && awaitedLocalCommandEnded(conversation, await adapter.parseLocalCommandEnds?.(sessionFile) ?? []))
    || (localCommandReadySince !== undefined && Date.now() - localCommandReadySince >= PANE_IDLE_FINALIZE_MS)
    || (awaitedTurnLanded(conversation, changes) && !await awaitedSendStillComing(binding));
  const settled = nextTurn(turn, { type: 'transcript_settled', turnComplete, paneIdleLongEnough, awaitedLanded, changes });
  await applyTurnEffects(session, conversation, settled.effects);
  if (settled.phase === 'idle') endReplyDraft(session.id);
  // Ended on the pane's word against the transcript's: kept, so a wrong
  // ending can be traced.
  if (turnComplete === false && settled.phase === 'idle') {
    await recordSessionEvent({
      sessionId: session.id, action: 'turn_ended_by_pane', result: 'ok', source: 'reconcile',
      detail: { paneIdleMs: Date.now() - (idleSince ?? Date.now()), transcriptQuietMs: Date.now() - changedAt },
    });
  }
}

// Busy wins over idle (the input box stays on screen while the CLI works);
// anything else — an unreadable pane, a local panel like /status, a
// permission prompt — is 'unknown', never a guess either way.
export function observePane(adapter: TranscriptAdapter, pane: string | null): PaneActivity {
  if (pane === null) return 'unknown';
  if (adapter.paneShowsBusy?.(pane)) return 'busy';
  if (adapter.paneShowsIdle?.(pane)) return 'idle';
  return 'unknown';
}

// The awaited send is a local command (`/` or, for a CLI whose transcript
// never records them, `!`), the transcript shows the CLI started no turn since
// (TranscriptAdapter.parseTurnStarts: a turn's start is written the moment the
// CLI takes a message in), and the pane, at its bottom, is the CLI's input box
// (RuntimeDriver.readInputReady: not a menu, not busy). Only where both
// readings exist: without the first, a command that prompts the model can't be
// told from one the CLI ran itself.
async function localCommandAtInputBox(
  conversation: ConversationSegment,
  adapter: TranscriptAdapter,
  sessionFile: string,
  runtime: RuntimeDriver | undefined,
  capture: () => Promise<{ screen: string; scrolledBack: boolean } | null>,
): Promise<boolean> {
  const isLocal = runsLocally(deliveryRulesOf(adapter), conversation.lastUserMessageText ?? '');
  if (!isLocal || !adapter.parseTurnStarts || !runtime?.readInputReady) return false;
  if (turnStartedSinceSend(conversation, await adapter.parseTurnStarts(sessionFile))) return false;
  const captured = await capture();
  return !!captured && !captured.scrolledBack && runtime.readInputReady(captured.screen);
}

/**
 * A replying session's transcript just changed: what is written so far is
 * stored (and so sent to the chat) now, without waiting for the file to go
 * quiet. Only imports — whether the turn is over is still decided by
 * pollOne once the transcript has been quiet (STABLE_POLLS_BEFORE_FINAL),
 * and anything pollOne does first (following a moved transcript, a turn
 * baseline) has happened once it has watched this turn's transcript.
 */
export async function importWrittenTurns(sessionId: string): Promise<void> {
  await withSessionLock(sessionId, async () => {
    const session = await registry.getSession(sessionId);
    if (!session || activeTurnPhase(session) !== 'replying' || session.clearPending) return;
    if (!trackerFor(session.id).waiting) return;
    const binding = resolvedBinding(session);
    if (!binding) return;
    const changes = await readTurnChanges(binding);
    // Before the import is published: the chat never shows a block twice.
    if (hasTurnChanges(changes)) noteTranscriptWritten(session.id);
    await applyTurnEffects(session, binding.conversation, nextTurn(turnStateOf(session), { type: 'transcript_written', changes }).effects);
  });
}
