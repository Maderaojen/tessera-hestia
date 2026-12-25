import { isBangCommand, type SendDeliveryState } from '../contract/sessions.js';
import type { OutgoingSend } from '../records/types.js';
import type { SendStage, Signal } from './types.js';

// The core's facts about the running CLIs (signals/types.ts), told to the
// modules that listen (ModuleHost.signals; the notice log keeps them). Nobody listening, emitting costs one check:
// a signal is built only when someone hears it. A listener that throws is
// logged and never reaches the caller: emitting has no effect on the core.

export type { Signal } from './types.js';

type Listener = (signal: Signal) => void;
const listeners = new Set<Listener>();

/** Hears every signal from now on; returns the unsubscribe. */
export function onSignal(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Tells the listeners; `build` runs only when there is one. */
export function emitSignal(build: () => Signal | null): void {
  if (listeners.size === 0) return;
  let signal: Signal | null;
  try {
    signal = build();
  } catch (err) {
    console.error('[signals] signal_build_failed', err);
    return;
  }
  if (!signal) return;
  for (const listener of listeners) {
    try {
      listener(signal);
    } catch (err) {
      console.error('[signals] signal_listener_failed', err);
    }
  }
}

// A pane's sample: its last lines, trimmed, at most this long.
const SAMPLE_LINES = 40;
const SAMPLE_CHARS = 4000;

/** The last lines of a pane, as a signal keeps them. */
export function paneSample(pane: string): string {
  const lines = pane.split('\n').map((line) => line.trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  const text = lines.slice(-SAMPLE_LINES).join('\n');
  return text.length > SAMPLE_CHARS ? text.slice(-SAMPLE_CHARS) : text;
}

/** Whether a send is a `/` command the CLI runs itself (sync/delivery.ts recordSend skips those). */
export function isSlashSend(text: string): boolean {
  return text.trim().startsWith('/');
}

/** What a send says of itself, for a send signal. */
export function sendFacts(text: string): { text: string; bang: boolean; slash: boolean } {
  return { text, bang: isBangCommand(text), slash: isSlashSend(text) };
}

/**
 * How each tracked send moved between two reconciles (sync/delivery.ts
 * reconcileSends): gone from the list (confirmed, or dropped as a `!`
 * command the CLI doesn't record), received, flagged or unflagged.
 */
export function sendStageChanges(
  before: readonly OutgoingSend[],
  after: readonly OutgoingSend[],
  skipBang: boolean,
): { send: OutgoingSend; stage: SendStage }[] {
  const changes: { send: OutgoingSend; stage: SendStage }[] = [];
  for (const send of before) {
    if (send.cancelled) continue;
    const now = after.find((candidate) => candidate.at === send.at && candidate.text === send.text);
    if (!now) {
      changes.push({ send, stage: skipBang && isBangCommand(send.text) ? 'dropped' : 'confirmed' });
      continue;
    }
    if (now.receivedAt && !send.receivedAt) changes.push({ send: now, stage: 'received' });
    if (now.flagged && !send.flagged) changes.push({ send: now, stage: 'flagged' });
    if (!now.flagged && send.flagged) changes.push({ send: now, stage: 'unflagged' });
  }
  return changes;
}

/** The latest send's delivery state, when it changed (DeliveryStateSignal); nothing when it didn't. */
export function emitDeliveryState(
  session: { id: string },
  conversationId: string | null,
  runtimeId: string | null,
  before: SendDeliveryState | null | undefined,
  after: SendDeliveryState | null,
): void {
  if (before?.state === after?.state && before?.sentAt === after?.sentAt) return;
  const sentAt = after?.sentAt ?? before?.sentAt;
  if (!sentAt) return;
  emitSignal(() => ({
    type: 'delivery_state', at: new Date().toISOString(), sessionId: session.id, conversationId, runtimeId,
    sentAt, from: before?.sentAt === sentAt ? before.state : null, to: after?.state ?? null,
  }));
}

/**
 * A reading of the launch screen, `kind`
 * null for none; `pane` given for a screen no catalog lists, kept as its
 * sample.
 */
export function emitLaunchScreen(
  session: { id: string; activeConversationId?: string | null; runtimeId?: string | null },
  runtime: { runtimeId: string } | undefined,
  via: 'startup' | 'guard' | 'send',
  kind: string | null,
  screenId: string | null,
  pane: string | null,
): void {
  emitSignal(() => ({
    type: 'launch_screen', at: new Date().toISOString(), sessionId: session.id, conversationId: session.activeConversationId ?? null,
    runtimeId: runtime?.runtimeId ?? session.runtimeId ?? null, via, kind, screenId, ...(pane !== null ? { sample: paneSample(pane) } : {}),
  }));
}
