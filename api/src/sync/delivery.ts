import { DELIVERY_ECHO_TIMEOUT_MS, DELIVERY_RECEIPT_WINDOW_MS, TRANSCRIPT_CLOCK_SKEW_MS } from '../config.js';
import type { Msg } from '../providers/msg.js';
import type { OutgoingSend } from '../records/types.js';
import { isBangCommand, type DeliveryState, type SendDeliveryState } from '../contract/sessions.js';
import type { DeliveryRules } from '../providers/types.js';

export type { OutgoingSend };

// Enough to cover a burst of sends while a CLI is stuck behind a dialog;
// the oldest entries are the least useful to keep.
const MAX_TRACKED_SENDS = 10;

export type SendTrackingOptions = {
  // Skip `!` shell commands for CLIs whose transcript never records them
  // (DeliveryRules.bangUnrecorded, e.g. Agy 1.5.23).
  skipBang?: boolean;
  // How long a send may go with no evidence (DeliveryRules.graceMs).
  // Default DELIVERY_ECHO_TIMEOUT_MS.
  graceMs?: number;
  // When the CLI's pane was last seen busy (polling/index.ts): evidence it is
  // working on what it was sent, so no send made before it is unconfirmed
  // until a grace after it.
  paneBusyAt?: number;
};

/** The tracking options a CLI's delivery rules make (TranscriptAdapter.delivery). */
export function sendTracking(rules: DeliveryRules): SendTrackingOptions {
  return { skipBang: rules.bangUnrecorded, graceMs: rules.graceMs };
}

// Kept in the contract, where a module reads it too (a send it may take).
export { isBangCommand } from '../contract/sessions.js';

/**
 * Track a send until the transcript shows it. Slash commands are skipped:
 * they never produce a user-role transcript entry (see msg.ts isWrapper),
 * so tracking them would only ever raise false alarms. `!` shell commands are
 * skipped only when `options.skipBang` is set (CLIs like Agy run them locally
 * without writing to the transcript; Claude Code does record them).
 */
export function recordSend(
  sends: readonly OutgoingSend[] | undefined,
  text: string,
  at: string,
  midReply = false,
  options?: SendTrackingOptions,
): OutgoingSend[] {
  const current = [...(sends ?? [])];
  if (!text.trim() || text.trim().startsWith('/') || (options?.skipBang && isBangCommand(text))) return current;
  return [...current, { text, at, flagged: false, ...(midReply ? { midReply } : {}) }].slice(-MAX_TRACKED_SENDS);
}

/**
 * Settle tracked sends against the transcript's user messages, or against
 * nothing when no transcript is bound yet (e.g. a CLI whose transcript only
 * appears after its first prompt — exactly when a start-up dialog can eat
 * that prompt). A send is confirmed by a user message at or after it whose
 * text matches; anything unconfirmed past the timeout is flagged. Returns
 * null when nothing changed. `lastReplyingAt`: when a reply was last seen
 * in progress, which holds back the timeout of sends made mid-reply.
 * `turnStarts`: when the CLI started each turn, for a CLI that writes a
 * message only once the turn gets to it (TranscriptAdapter.parseTurnStarts).
 */
export function reconcileSends(
  sends: readonly OutgoingSend[] | undefined,
  messages: readonly Msg[] | null,
  now: number,
  lastReplyingAt?: number,
  turnStarts: readonly string[] = [],
  options?: SendTrackingOptions,
): OutgoingSend[] | null {
  if (!sends || sends.length === 0) return null;
  const userMessages = (messages ?? []).filter((message) => message.role === 'user');
  const used = new Set<number>();
  const usedStarts = new Set<string>(sends.flatMap((send) => send.receivedAt ? [send.receivedAt] : []));
  let changed = false;
  const next: OutgoingSend[] = [];
  for (const send of sends) {
    // Taken back by the CLI: its user record stays in the transcript, but
    // it never reached the conversation. Kept until put back or dismissed.
    if (send.cancelled) {
      next.push(send);
      continue;
    }
    // Pre-existing `!` commands tracked before this runtime stopped tracking
    // them (unrecordedBangCommands): drop cleanly so stale flags self-heal.
    if (options?.skipBang && isBangCommand(send.text)) {
      changed = true;
      continue;
    }
    const sentAt = Date.parse(send.at);
    const match = userMessages.findIndex((message, index) => !used.has(index)
      && (message.ts === null || !Number.isFinite(sentAt) || Date.parse(message.ts) >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS)
      && sameText(message.text, send.text));
    if (match >= 0) {
      used.add(match);
      changed = true;
      continue;
    }
    let current = send;
    // A send made from idle starts the CLI's next turn: one starting right
    // after it means the CLI took it in, even before its text shows up. A
    // mid-reply send starts nothing of its own, so it never counts.
    if (!current.receivedAt && !current.midReply && Number.isFinite(sentAt)) {
      const start = turnStarts.find((ts) => !usedStarts.has(ts) && withinReceipt(Date.parse(ts), sentAt));
      if (start) {
        usedStarts.add(start);
        current = { ...current, receivedAt: start, flagged: false };
        changed = true;
      }
    }
    // A received send waits for its text until the CLI writes its turn's
    // message; one that then isn't this text (cut short, or the turn was
    // not this send's after all) falls back to the plain clock.
    const receivedAt = current.receivedAt ? Date.parse(current.receivedAt) : NaN;
    const awaitingEcho = Number.isFinite(receivedAt) && !userMessages.some((message, index) => !used.has(index)
      && message.ts !== null && Date.parse(message.ts) >= receivedAt - TRANSCRIPT_CLOCK_SKEW_MS);
    // A mid-reply send waits in the CLI's queue until the reply ends (or
    // is taken in mid-turn, which the follow-up parse confirms), so its
    // clock starts over whenever a reply is still seen in progress. A send
    // made from idle keeps its plain clock: that reply is its own, and a
    // start-up dialog eating it must still surface.
    // The pane seen busy since the send (polling/index.ts) is evidence too: the
    // CLI is working on it (Codex compacting first, a long `!` command), so
    // the clock starts over from when it last was.
    const repliedFrom = current.midReply && lastReplyingAt !== undefined ? Math.max(sentAt, lastReplyingAt) : sentAt;
    const paneBusy = options?.paneBusyAt !== undefined && options.paneBusyAt >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS;
    const clockFrom = paneBusy ? Math.max(repliedFrom, options.paneBusyAt!) : repliedFrom;
    const overdue = !awaitingEcho && (!Number.isFinite(sentAt) || now - clockFrom >= (options?.graceMs ?? DELIVERY_ECHO_TIMEOUT_MS));
    if (overdue && !current.flagged) {
      next.push({ ...current, flagged: true });
      changed = true;
    } else if (!overdue && current.flagged && (current.midReply || paneBusy)) {
      // Flagged while nothing showed, and evidence seen since (the reply it
      // waits on still in progress, the pane busy): not lost.
      next.push({ ...current, flagged: false });
      changed = true;
    } else {
      next.push(current);
    }
  }
  return changed ? next : null;
}

function withinReceipt(startedAt: number, sentAt: number): boolean {
  return startedAt >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS && startedAt <= sentAt + DELIVERY_RECEIPT_WINDOW_MS;
}

export type SendTransition =
  | { kind: 'received'; send: OutgoingSend; wasFlagged: boolean }
  | { kind: 'flagged'; send: OutgoingSend }
  | { kind: 'confirmed'; send: OutgoingSend };

/**
 * What changed for each send between two reconciles, for the session
 * events: a send taken as received (and whether it had already been shown
 * as undelivered), flagged, or confirmed after either. A send that is
 * simply confirmed in time is not worth a line.
 */
export function sendTransitions(
  before: readonly OutgoingSend[],
  after: readonly OutgoingSend[],
  options?: SendTrackingOptions,
): SendTransition[] {
  const transitions: SendTransition[] = [];
  for (const send of before) {
    const now = after.find((candidate) => candidate.at === send.at && candidate.text === send.text);
    if (!now) {
      if ((send.flagged || send.receivedAt) && !(options?.skipBang && isBangCommand(send.text))) {
        transitions.push({ kind: 'confirmed', send });
      }
      continue;
    }
    if (now.cancelled) continue;
    if (now.receivedAt && !send.receivedAt) transitions.push({ kind: 'received', send: now, wasFlagged: send.flagged });
    if (now.flagged && !send.flagged) transitions.push({ kind: 'flagged', send: now });
  }
  return transitions;
}

/**
 * The send at `at` was taken back by the CLI before any reply
 * (sync/cancelledSend.ts): kept as one that didn't arrive, to be put back
 * into the composer or dismissed. Tracked again when it was confirmed
 * already (its user record is in the transcript all the same).
 */
export function markCancelled(sends: readonly OutgoingSend[] | undefined, text: string, at: string): OutgoingSend[] {
  const cancelled: OutgoingSend = { text, at, flagged: true, cancelled: true };
  const rest = (sends ?? []).filter((send) => send.at !== at);
  return [...rest, cancelled].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-MAX_TRACKED_SENDS);
}

/**
 * The latest send's delivery state (contract SendDeliveryState) after its
 * tracked sends changed: from its tracked entry when it has one; `gone` says
 * what its leaving the list means (`confirmed` by the reconcile; null when
 * dismissed, or let go untracked). Null when nothing is tracked for it (no
 * send, a `/` command, a `!` command the CLI doesn't record). The same
 * object back when nothing changed, so `since` stays when it began.
 */
export function nextDeliveryState(
  previous: SendDeliveryState | null | undefined,
  latest: { text: string | null; at: string | null },
  sends: readonly OutgoingSend[] | undefined,
  now: string,
  gone: DeliveryState | null = null,
): SendDeliveryState | null {
  if (!latest.text || !latest.at) return null;
  const send = sends?.find((candidate) => candidate.at === latest.at && candidate.text === latest.text);
  const ours = previous?.sentAt === latest.at ? previous : null;
  const state: DeliveryState | null = send
    ? send.cancelled ? 'cancelled' : send.flagged ? 'unconfirmed' : send.receivedAt ? 'confirmed' : 'awaiting'
    : ours ? gone : null;
  if (!state) return null;
  if (ours?.state === state) return ours;
  return { state, since: now, sentAt: latest.at };
}

/** The conversation patch that writes `next` (nextDeliveryState), or nothing when it is what was there. */
export function deliveryStatePatch(
  previous: SendDeliveryState | null | undefined,
  next: SendDeliveryState | null,
): { deliveryState?: SendDeliveryState | null } {
  return (previous ?? null) === next ? {} : { deliveryState: next };
}

/**
 * What a conversation writes when its tracked sends become `next` (the
 * poll's reconcile, a send dismissed): the list, the pending bubble's text
 * (the latest send, while it is flagged and still the last message), and
 * the latest send's delivery state (`gone`: nextDeliveryState's).
 */
export function unconfirmedSendsUpdate(
  conversation: { lastUserMessageText?: string | null; lastUserMessageAt?: string | null; deliveryState?: SendDeliveryState | null },
  next: OutgoingSend[],
  now: string,
  gone: DeliveryState | null = null,
): { patch: { unconfirmedSends: OutgoingSend[]; deliveryUnconfirmedText: string | null; deliveryState?: SendDeliveryState | null }; deliveryState: SendDeliveryState | null } {
  const latest = next.at(-1);
  const deliveryUnconfirmedText = latest?.flagged && latest.text === conversation.lastUserMessageText ? latest.text : null;
  const awaited = { text: conversation.lastUserMessageText ?? null, at: conversation.lastUserMessageAt ?? null };
  const deliveryState = nextDeliveryState(conversation.deliveryState, awaited, next, now, gone);
  return { patch: { unconfirmedSends: next, deliveryUnconfirmedText, ...deliveryStatePatch(conversation.deliveryState, deliveryState) }, deliveryState };
}

/** Drop one tracked send (dismissed, or put back into the composer). */
export function dismissSend(sends: readonly OutgoingSend[] | undefined, at: string): OutgoingSend[] | null {
  if (!sends?.some((send) => send.at === at)) return null;
  return sends.filter((send) => send.at !== at);
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// CLIs may store a prompt slightly reformatted (whitespace, a wrapper
// prefix, a pasted-text placeholder), so long texts also match by
// containment; short ones must match exactly to avoid "hi" ⊂ "hi there".
export function sameText(transcriptText: string, sentText: string): boolean {
  const a = normalize(transcriptText);
  const b = normalize(sentText);
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 12 && (a.includes(b) || b.includes(a));
}
