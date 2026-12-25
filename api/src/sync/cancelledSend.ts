import { DELIVERY_RECEIPT_WINDOW_MS, TRANSCRIPT_CLOCK_SKEW_MS } from '../config.js';
import type { Msg } from '../providers/msg.js';
import * as registry from '../registry/index.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import { recordSessionEvent } from '../records/session-events.js';
import * as multiplexer from '../multiplexer/index.js';
import type { ConversationSegment, ManagedSession } from '../records/types.js';
import { resolvedBinding } from './binding.js';
import { sameText } from './delivery.js';
import { clearInputBox, readInputBox, readsInputBox, sleep } from './inputBox.js';
import { applyTurnEffects } from './turnEffects.js';
import { nextTurn, turnStateOf } from './turnMachine.js';
import { emitSignal, sendFacts } from '../signals/index.js';

// A send the CLI took back. Claude Code 2.1.314 (providers/claude-input-box.ts):
// an Esc before any reply was written — the app's stop button, the terminal,
// the control keys — cancels the send and puts its text back into the
// CLI's input box; the transcript keeps only its user record, with no reply
// and no interrupt marker. Nothing in the transcript says it is over, so
// the app would wait on it for good, and the next message typed in would
// join the text left in the box. Here the send is recognized by that text
// in the box, and handled as an outcome of its own: the turn ends, the
// box is emptied, and the app's send is offered back.

type SendRecord = Pick<ConversationSegment, 'lastUserMessageText' | 'lastUserMessageAt'>
  & Partial<Pick<ConversationSegment, 'unconfirmedSends' | 'terminalMessageAts'>>;

export type OwnSend = { text: string; at: string; cancelled: boolean };

/**
 * The app's sends the CLI's box may hold, oldest first: the cancelled ones
 * still kept, and the latest send unless it was typed in the terminal.
 */
export function ownSends(conversation: SendRecord): OwnSend[] {
  const sends: OwnSend[] = (conversation.unconfirmedSends ?? [])
    .filter((send) => send.cancelled)
    .map((send) => ({ text: send.text, at: send.at, cancelled: true }));
  const { lastUserMessageText: text, lastUserMessageAt: at } = conversation;
  if (text && at && !conversation.terminalMessageAts?.includes(at) && !sends.some((send) => send.at === at)) {
    sends.push({ text, at, cancelled: false });
  }
  return sends;
}

export type BoxReading = { kind: 'empty' } | { kind: 'unread' } | { kind: 'own'; send: OwnSend } | { kind: 'other' };

/** What the box holds against the app's own sends (the newest that matches). */
export function classifyBox(box: string | null, own: readonly OwnSend[], holds: (box: string, text: string) => boolean): BoxReading {
  if (box === null) return { kind: 'unread' };
  if (box.trim() === '') return { kind: 'empty' };
  const send = [...own].reverse().find((candidate) => holds(box, candidate.text));
  return send ? { kind: 'own', send } : { kind: 'other' };
}

// Right after a send the box can still show the text just typed for a
// frame or two; the CLI takes it well within this.
const SEND_SETTLE_MS = 1_500;

export type CancelCandidate = { text: string; at: string; offer: boolean };

/**
 * The latest send, while the transcript holds no reply to it — the shape a
 * send the CLI took back leaves. Only a candidate: the box has to hold its
 * text too. null for none, a send just made, or one already cancelled.
 */
export function cancelledSendCandidate(conversation: SendRecord, messages: readonly Msg[], now: number): CancelCandidate | null {
  const { lastUserMessageText: text, lastUserMessageAt: at } = conversation;
  const sentAt = Date.parse(at ?? '');
  if (!text || !at || Number.isNaN(sentAt) || now - sentAt < SEND_SETTLE_MS) return null;
  if (conversation.unconfirmedSends?.some((send) => send.at === at && send.cancelled)) return null;
  const replied = messages.some((message) => message.role === 'assistant'
    && (message.ts === null || Date.parse(message.ts) >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS));
  if (replied) return null;
  return { text, at, offer: !conversation.terminalMessageAts?.includes(at) };
}

/**
 * Whether a user message in the transcript is the record a cancelled send
 * left there (its words, written right after it was sent): not a message
 * typed in the terminal, and no turn of its own.
 */
export function isCancelledSendRecord(conversation: Pick<ConversationSegment, 'unconfirmedSends'>, message: Pick<Msg, 'text' | 'ts'>): boolean {
  const at = Date.parse(message.ts ?? '');
  return (conversation.unconfirmedSends ?? []).some((send) => {
    const sentAt = Date.parse(send.at);
    return !!send.cancelled && sameText(message.text, send.text) && !Number.isNaN(at)
      && at >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS && at <= sentAt + DELIVERY_RECEIPT_WINDOW_MS;
  });
}

type Via = 'stop' | 'terminal' | 'next_send';

/** What the take-back check read when it decided, for the notice log (signals/). */
export type CancelReading = { box: string | null; recorded: boolean | null; resubmitted: boolean };

// A box text kept with a cancel signal, at most this long.
const BOX_SAMPLE_CHARS = 200;

/**
 * Ends the cancelled send: the turn, if still going, ends (endedBy
 * 'cancelled'); the app's text is emptied out of the box and kept with the
 * sends that didn't arrive (offered back in the chat); a session event
 * says so. A send typed in the terminal is left in the box.
 *
 * An app send the box can't be emptied of is not settled: what was read as
 * the box then wasn't the box the CLI edits (the 「好」 of 2026-12-14 read
 * as cancelled after it went in, test/sync/cancelledSendResubmitted.test.ts),
 * and offering it back would also leave its text there to join the next
 * one typed. It stays tracked, the session event saying so
 * (result 'box_not_cleared'), and isn't tried again (heldInBox). Whether
 * it was settled.
 */
export async function settleCancelledSend(
  session: ManagedSession,
  conversation: ConversationSegment,
  runtime: RuntimeDriver,
  candidate: CancelCandidate,
  via: Via,
  reading: CancelReading = { box: null, recorded: null, resubmitted: false },
): Promise<boolean> {
  const cleared = candidate.offer && readsInputBox(runtime)
    ? await clearInputBox(session.tmuxName, runtime, candidate.text)
    : false;
  if (candidate.offer && !cleared) {
    heldInBox.set(session.id, candidate.at);
    await recordSessionEvent({
      sessionId: session.id, action: 'send_cancelled', result: 'box_not_cleared', source: via === 'terminal' ? 'reconcile' : 'app',
      detail: { sentAt: candidate.at, preview: candidate.text.slice(0, 40), via },
    });
    return false;
  }
  emitSignal(() => ({
    type: 'send', stage: candidate.offer ? 'cancelled' : 'dismissed', at: new Date().toISOString(),
    sessionId: session.id, conversationId: conversation.id, runtimeId: runtime.runtimeId, sentAt: candidate.at, ...sendFacts(candidate.text),
    cancel: { via, box: reading.box === null ? null : reading.box.trim().slice(0, BOX_SAMPLE_CHARS), recorded: reading.recorded, resubmitted: reading.resubmitted, cleared },
  }));
  const { effects } = nextTurn(turnStateOf(session), { type: 'send_cancelled', ...candidate });
  await applyTurnEffects(session, conversation, effects);
  await recordSessionEvent({
    sessionId: session.id,
    action: 'send_cancelled',
    result: 'ok',
    source: via === 'terminal' ? 'reconcile' : 'app',
    detail: { sentAt: candidate.at, preview: candidate.text.slice(0, 40), via, offered: candidate.offer, cleared },
  });
  return true;
}

/**
 * After the stop button's Esc, while no interrupted reply has shown up:
 * whether the CLI took the send back instead (its text in the box), and if
 * so, the send settled as cancelled. The Esc was the app's own, so one
 * reading is enough.
 */
export async function noticeCancelledAfterStop(
  session: ManagedSession,
  conversation: ConversationSegment,
  runtime: RuntimeDriver | undefined,
  messages: readonly Msg[],
): Promise<boolean> {
  if (!readsInputBox(runtime)) return false;
  const candidate = cancelledSendCandidate(conversation, messages, Number.POSITIVE_INFINITY);
  if (!candidate || heldInBox.get(session.id) === candidate.at) return false;
  const box = await readInputBox(session.tmuxName, runtime);
  if (box === null || !runtime.inputBox.holdsCancelled(box, candidate.text)) return false;
  return settleCancelledSend(session, conversation, runtime, candidate, 'stop', {
    box, recorded: sendReachedTranscript(messages, candidate.text, candidate.at), resubmitted: resubmitted.get(session.id)?.at === candidate.at,
  });
}

// Per session: the send whose text was last seen back in the box while
// replying. An Esc nobody here sent is taken as cancelling only once two
// polls in a row see it.
const seenInBox = new Map<string, string>();
// Per session: the send this poller already pressed Enter for once, found
// in the box without ever reaching the transcript, and when.
const resubmitted = new Map<string, { at: string; pressedAt: number }>();
// Per session: the send a take-back was found for whose text the box
// couldn't be emptied of (settleCancelledSend), not tried again.
const heldInBox = new Map<string, string>();

/**
 * Whether the transcript has the user record a send leaves once the CLI
 * took it in — what a send it then took back (Esc) still has, and one whose
 * Enter was lost never has.
 */
export function sendReachedTranscript(messages: readonly Msg[], text: string, at: string): boolean {
  const sentAt = Date.parse(at);
  return messages.some((message) => message.role === 'user' && sameText(message.text, text)
    && (message.ts === null || Number.isNaN(sentAt) || Date.parse(message.ts) >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS));
}

/**
 * While replying, with the pane idle: the send's text still in the box,
 * with no reply in the transcript, two polls in a row. Two things leave
 * that, told apart by the transcript:
 * - its user record is there: an Esc from the terminal or the control keys
 *   took it back; settled as cancelled.
 * - it isn't: the CLI never took it in (an Enter it lost, sync/submitCheck.ts),
 *   so Enter is pressed for it, once. Still there after that, it is settled
 *   as cancelled all the same, its text offered back in the chat, so
 *   nothing waits on it for good. Its user record written after that Enter
 *   is the Enter's delivery, not a take-back: left alone (the 「好」 of
 *   2026-12-14, test/sync/cancelledSendResubmitted.test.ts).
 */
export async function noticeCancelledWhileReplying(
  session: ManagedSession,
  conversation: ConversationSegment,
  runtime: RuntimeDriver | undefined,
  messages: () => Promise<readonly Msg[]>,
  now = Date.now(),
): Promise<boolean> {
  if (!readsInputBox(runtime)) return false;
  const transcript = await messages();
  const candidate = cancelledSendCandidate(conversation, transcript, now);
  const box = candidate ? await readInputBox(session.tmuxName, runtime) : null;
  if (!candidate || heldInBox.get(session.id) === candidate.at || box === null || !runtime.inputBox.holdsCancelled(box, candidate.text)) {
    seenInBox.delete(session.id);
    return false;
  }
  if (seenInBox.get(session.id) !== candidate.at) {
    seenInBox.set(session.id, candidate.at);
    return false;
  }
  seenInBox.delete(session.id);
  const recorded = sendReachedTranscript(transcript, candidate.text, candidate.at);
  const pressed = resubmitted.get(session.id);
  const pressedBefore = pressed?.at === candidate.at;
  if (pressedBefore && sendReachedTranscript(transcript, candidate.text, new Date(pressed.pressedAt).toISOString())) return false;
  if (!recorded && !pressedBefore) {
    resubmitted.set(session.id, { at: candidate.at, pressedAt: now });
    await multiplexer.sendKey(session.tmuxName, 'Enter');
    emitSignal(() => ({
      type: 'send', stage: 'resubmitted', at: new Date().toISOString(), sessionId: session.id, conversationId: conversation.id,
      runtimeId: runtime.runtimeId, sentAt: candidate.at, ...sendFacts(candidate.text),
    }));
    await recordSessionEvent({
      sessionId: session.id, action: 'send_resubmitted', result: 'ok', source: 'reconcile',
      detail: { sentAt: candidate.at, preview: candidate.text.slice(0, 40) },
    });
    return false;
  }
  resubmitted.delete(session.id);
  return settleCancelledSend(session, conversation, runtime, candidate, 'terminal', { box, recorded, resubmitted: pressedBefore });
}

export type BoxGate = { ok: true; session: ManagedSession } | { ok: false };

// A send just made may still be on its way out of the box.
const RECENT_SEND_RECHECK_MS = 300;

/**
 * Before anything is typed into the CLI: its input box has to be empty, or
 * typed text would join what is there. Holding one of the app's own sends
 * the CLI took back, it is emptied first (and that send settled as
 * cancelled if nothing had noticed yet); holding anything else — typed in
 * the terminal — nothing is typed. A box that can't be read lets the send
 * through, as before.
 */
export async function clearInputBoxBeforeTyping(session: ManagedSession, runtime: RuntimeDriver | undefined): Promise<BoxGate> {
  if (!readsInputBox(runtime)) return { ok: true, session };
  const conversation = session.conversations?.find((candidate) => candidate.id === session.activeConversationId);
  if (!conversation) return { ok: true, session };
  const own = ownSends(conversation);
  let boxText = await readInputBox(session.tmuxName, runtime);
  let reading = classifyBox(boxText, own, runtime.inputBox.holdsCancelled);
  if (reading.kind === 'own' && !reading.send.cancelled && Date.now() - Date.parse(reading.send.at) < SEND_SETTLE_MS) {
    await sleep(RECENT_SEND_RECHECK_MS);
    boxText = await readInputBox(session.tmuxName, runtime);
    reading = classifyBox(boxText, own, runtime.inputBox.holdsCancelled);
  }
  if (reading.kind === 'empty' || reading.kind === 'unread') return { ok: true, session };
  if (reading.kind === 'other') return { ok: false };
  const { send } = reading;
  // The latest send's words, not yet known as taken back: only while the
  // transcript has no reply to it. After a reply they are someone typing
  // the same words again, left alone.
  if (!send.cancelled && !await stillUnanswered(session, conversation, send)) return { ok: false };
  if (!send.cancelled) {
    const settled = await settleCancelledSend(session, conversation, runtime, { text: send.text, at: send.at, offer: true }, 'next_send', {
      box: boxText, recorded: null, resubmitted: resubmitted.get(session.id)?.at === send.at,
    });
    if (!settled) return { ok: false };
  } else if (!await clearInputBox(session.tmuxName, runtime, send.text)) {
    return { ok: false };
  }
  const fresh = await registry.getSession(session.id);
  if (!fresh) return { ok: false };
  const box = await readInputBox(session.tmuxName, runtime);
  return box === '' || box === null ? { ok: true, session: fresh } : { ok: false };
}

async function stillUnanswered(session: ManagedSession, conversation: ConversationSegment, send: OwnSend): Promise<boolean> {
  const binding = resolvedBinding(session);
  if (!binding) return false;
  const messages = await binding.adapter.parseMessages(binding.file).catch(() => null);
  const candidate = messages && cancelledSendCandidate(conversation, messages, Number.POSITIVE_INFINITY);
  return !!candidate && candidate.at === send.at;
}

export function __resetForTests(): void {
  seenInBox.clear();
  resubmitted.clear();
  heldInBox.clear();
}
