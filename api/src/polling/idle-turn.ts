import { STABLE_POLLS_BEFORE_FINAL } from '../config.js';
import * as registry from '../registry/index.js';
import type { TranscriptAdapter } from '../providers/types.js';
import { activeTurnPhase } from '../records/types.js';
import { recordSessionEvent } from '../records/session-events.js';
import { lifecycleEvents, turnView } from '../cli-events/index.js';
import { isTurnEnd } from '../cli-events/types.js';
import { BACKGROUND_TURN_QUIET_MS } from '../sync/backgroundAgents.js';
import { activeConversation, ensureBinding, establishTurnBaseline, followMovedTranscript, followTranscriptContinuation } from '../sync/binding.js';
import { isCancelledSendRecord } from '../sync/cancelledSend.js';
import { noteHeldElsewhere } from '../sync/heldElsewhere.js';
import { readFingerprint, sameFingerprint, trackerFor } from '../sync/tracker.js';
import { applyTurnEffects } from '../sync/turnEffects.js';
import { nextTurn, turnStateOf } from '../sync/turnMachine.js';
import { readTurnChanges } from '../sync/turns.js';
import { followTypedClear } from '../sync/typedClear.js';
import { followTypedResume } from '../sync/typedResume.js';

// An idle turn can still gain conversation without going through the
// API at all — the user typing straight into the tmux pane. Without this,
// nothing would read the transcript until the next send from the app
// flipped the turn back to replying, so the chat view silently fell
// behind. Two cheap-by-default reactions, both keyed on the transcript's
// fingerprint changing:
// - a new real user message with no reply yet → flip to replying, so the
//   normal pollOne path (stop button, stuck hint, finalization) takes over;
// - otherwise, once the file has gone quiet, import any complete turns not
//   stored yet (also catches up anything a past bug/restart skipped).
export async function pollIdle(sessionId: string): Promise<void> {
  const session = await registry.getSession(sessionId);
  if (!session || activeTurnPhase(session) !== 'idle') return;
  await noteHeldElsewhere(session).catch(() => {});
  if (await followTypedClear(session, activeConversation(session))) return;
  if (await followTypedResume(session, activeConversation(session))) return;
  // Only a transcript the session id names is looked for while idle; a
  // just-bound one is read from the next poll on.
  const bound = await ensureBinding(session, { withoutSessionId: false });
  if (!bound || bound.justBound) return;
  const { binding } = bound;
  const { conversation, adapter, file } = binding;
  if (await followMovedTranscript(binding) || await followTranscriptContinuation(binding)) return;
  // A recovered CLI may already have turns in its verified transcript: the
  // baseline is set before ready-state import, just as pollOne does.
  if (await establishTurnBaseline(binding)) return;
  // A turn end the CLI's hook told after the app had ended the turn (on
  // the pane's guess, a stop hook's continuation) or of the CLI's own turn
  // while idle: noted, for the turn-ended watch (module-host/sessions.ts).
  const hookEvents = await lifecycleEvents(conversation);
  const lastHookEnd = hookEvents.filter(isTurnEnd).at(-1);
  if (lastHookEnd && Date.parse(lastHookEnd.at) > (Date.parse(session.cliTurnEndedAt ?? '') || 0)) {
    const changes = await readTurnChanges(binding);
    await applyTurnEffects(session, conversation, nextTurn(turnStateOf(session), { type: 'cli_turn_ended', at: lastHookEnd.at, changes }).effects);
    return;
  }
  // By the hook, no turn is going: the transcript's open end isn't one.
  const hookView = turnView(hookEvents, Number.NaN);
  const hookSaysIdle = hookView.hooksSeen && !hookView.openNow;
  const fingerprint = await readFingerprint(file);
  if (!fingerprint) return;
  const tracker = trackerFor(session.id);
  const prev = tracker.ready;
  if (!prev || !sameFingerprint(prev.fingerprint, fingerprint)) {
    tracker.ready = { fingerprint, stableCount: 1, checked: false };
    const messages = await adapter.parseMessages(file);
    const last = [...messages].reverse().find((message) => message.role === 'user');
    const lastAt = last?.ts ? Date.parse(last.ts) : NaN;
    const lastStoredAt = Date.parse(conversation.turns.at(-1)?.user.at ?? '');
    const lastSentAt = Date.parse(conversation.lastUserMessageAt ?? '');
    // A send the CLI took back leaves its user record behind (sync/cancelledSend.ts).
    const isNewUserMessage = !Number.isNaN(lastAt)
      && (Number.isNaN(lastStoredAt) || lastAt > lastStoredAt)
      && (Number.isNaN(lastSentAt) || lastAt > lastSentAt)
      && !isCancelledSendRecord(conversation, last!);
    // Still in progress: no reply text at all yet, or the adapter's
    // structural signal says the reply isn't finished (a CLI working through
    // tool calls writes interim text, so "last message is the user's" alone
    // misses most real turns). A finished one is left to the import below.
    const inProgress = isNewUserMessage && (
      messages.at(-1)?.role === 'user'
      || await adapter.isTurnComplete(file).then((result) => result.status === 'supported' && !result.value)
    );
    if (last?.ts && inProgress) {
      tracker.ready = undefined;
      // Recorded as if it had been sent from the app, so the stuck-hint
      // clock and the delivery-echo check measure from this message rather
      // than from whatever the app last sent.
      const { effects } = nextTurn(turnStateOf(session), { type: 'terminal_message', text: last.text, at: last.ts });
      await applyTurnEffects(session, conversation, effects);
    }
    return;
  }

  const stableCount = prev.stableCount + 1;
  tracker.ready = { ...prev, stableCount };
  if (prev.checked || stableCount < STABLE_POLLS_BEFORE_FINAL) return;
  tracker.ready = { ...prev, stableCount, checked: true };

  // The transcript is the authority on whether a turn is going, not what the
  // app last did: a turn a person opened that is still being written after
  // the app ended it (a stop the CLI never took, a pane misread as idle) is
  // the session replying again. Only once written after that end, so one
  // that never closes (a dangling tool_use) isn't reopened over and over.
  const openTurn = await adapter.openTurnAtEnd?.(file).catch(() => null) ?? null;
  const writtenSinceEnd = fingerprint.mtimeMs > (tracker.turnEndedAt ?? 0)
    && Date.now() - fingerprint.mtimeMs < BACKGROUND_TURN_QUIET_MS;
  if (openTurn?.openedBy === 'user' && writtenSinceEnd && !hookSaysIdle) {
    tracker.ready = undefined;
    const message = await unrecordedOpeningMessage(adapter, file, conversation, openTurn.at);
    await applyTurnEffects(session, conversation, nextTurn(turnStateOf(session), { type: 'open_turn', message }).effects);
    await recordSessionEvent({
      sessionId: session.id, action: 'turn_reopened', result: 'ok', source: 'reconcile',
      detail: { openedAt: openTurn.at, fromTerminal: !!message, turnEndedAt: tracker.turnEndedAt ? new Date(tracker.turnEndedAt).toISOString() : null },
    });
    return;
  }
  const completion = await adapter.isTurnComplete(file);
  // A turn still going (the CLI's own, woken by a background result) shows
  // as it is written; any other unfinished one waits for its end.
  if (completion.status === 'supported' && !completion.value && !openTurn) return;
  const changes = await readTurnChanges(binding);
  const { effects } = nextTurn(turnStateOf(session), {
    type: 'transcript_settled',
    turnComplete: completion.status === 'supported' ? completion.value : null,
    paneIdleLongEnough: false, awaitedLanded: false, changes, turnOpen: !!openTurn,
  });
  await applyTurnEffects(session, conversation, effects);
}

// The message an open turn started with, when it was typed in the terminal
// and never recorded as sent (newer than anything stored or sent); null
// when the app sent it or already has it.
async function unrecordedOpeningMessage(
  adapter: TranscriptAdapter,
  file: string,
  conversation: { turns: { user: { at: string | null } }[]; lastUserMessageAt: string | null },
  openedAt: string | null,
): Promise<{ text: string; at: string } | null> {
  const at = Date.parse(openedAt ?? '');
  if (!openedAt || Number.isNaN(at)) return null;
  const known = [conversation.turns.at(-1)?.user.at, conversation.lastUserMessageAt].map((value) => Date.parse(value ?? ''));
  if (known.some((value) => !Number.isNaN(value) && value >= at)) return null;
  const message = (await adapter.parseMessages(file)).find((candidate) => candidate.role === 'user' && candidate.ts === openedAt);
  return message ? { text: message.text, at: openedAt } : null;
}
