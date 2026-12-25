import type { QueuedStage, SendEvent, SendStage } from '../contract/send-stages.js';
import { QUEUED_STAGES } from '../contract/send-stages.js';
import type { DeliveryState, SendDeliveryState } from '../contract/sessions.js';
import type { QueuedSend } from '../records/types.js';

// One message's life, as data (the
// flow in words): every way a message moves from one stage to the next,
// for every message — a new session's first, one sent to a session whose
// CLI isn't up yet, any other. Pure. The host moves a message only through
// nextSendStage: what holds it before it is typed (services/queuedSend.ts) and
// what tracks it after (sync/delivery.ts nextDeliveryState, whose every
// step is checked against this table in api/test/sync/sendLifecycle.test.ts).
// `null`: no stage — not yet the host's (from), or done with (to).

export type SendTransition = { from: SendStage | null; event: SendEvent; to: SendStage | null };

const before: readonly (SendStage | null)[] = [null, 'starting', 'waiting_answer'];

export const SEND_TRANSITIONS: readonly SendTransition[] = [
  // Held: the CLI isn't up, or isn't at its input box.
  { from: null, event: 'queued', to: 'starting' },
  { from: 'starting', event: 'screen_shown', to: 'waiting_answer' },
  // Still held, by another screen (what it waits on changes).
  { from: 'waiting_answer', event: 'screen_shown', to: 'waiting_answer' },
  { from: 'waiting_answer', event: 'screen_gone', to: 'starting' },
  { from: 'starting', event: 'launch_failed', to: 'start_failed' },
  { from: 'waiting_answer', event: 'launch_failed', to: 'start_failed' },
  // Typed, and its CLI ended without taking it in (sync/untakenSends.ts).
  { from: 'awaiting', event: 'cli_ended', to: 'start_failed' },
  { from: 'start_failed', event: 'relaunched', to: 'starting' },
  ...QUEUED_STAGES.map((from) => ({ from, event: 'withdrawn' as const, to: null })),
  // Typed into the CLI's own input box: from here on, any send.
  ...before.map((from) => ({ from, event: 'typed' as const, to: 'awaiting' as const })),
  // 仍要送出: typed past a screen the host can't read (unknown_screen).
  { from: 'waiting_answer', event: 'forced', to: 'awaiting' },
  { from: 'awaiting', event: 'evidence', to: 'confirmed' },
  { from: 'unconfirmed', event: 'evidence', to: 'confirmed' },
  { from: 'awaiting', event: 'grace_passed', to: 'unconfirmed' },
  { from: 'unconfirmed', event: 'busy_seen', to: 'awaiting' },
  { from: 'awaiting', event: 'taken_back', to: 'cancelled' },
  { from: 'unconfirmed', event: 'taken_back', to: 'cancelled' },
  { from: 'confirmed', event: 'taken_back', to: 'cancelled' },
  { from: 'unconfirmed', event: 'dismissed', to: null },
  { from: 'cancelled', event: 'dismissed', to: null },
];

/**
 * Where `event` takes a message at `from`; undefined when the table has no
 * such move (the caller leaves the message where it is).
 */
export function nextSendStage(from: SendStage | null, event: SendEvent): SendStage | null | undefined {
  const found = SEND_TRANSITIONS.find((transition) => transition.from === from && transition.event === event);
  return found ? found.to : undefined;
}

/** Whether the table lets a message go from `from` to `to` by any event. */
export function sendMoveAllowed(from: SendStage | null, to: SendStage | null): boolean {
  return from === to || SEND_TRANSITIONS.some((transition) => transition.from === from && transition.to === to);
}

/** Whether `stage` is one a message waits on the host in, not typed yet. */
export function isQueuedStage(stage: SendStage | null | undefined): stage is QueuedStage {
  return (QUEUED_STAGES as readonly (SendStage | null | undefined)[]).includes(stage);
}

/** The stages after typing are the delivery states (contract DeliveryState). */
export function isDeliveryState(stage: SendStage | null | undefined): stage is DeliveryState {
  return stage === 'awaiting' || stage === 'confirmed' || stage === 'unconfirmed' || stage === 'cancelled';
}

/** A message's stage while the host holds it (services/queuedSend.ts), as the DTO's deliveryState. */
export function queuedDeliveryState(queued: QueuedSend | null | undefined): SendDeliveryState | null {
  if (!queued) return null;
  return {
    state: queued.stage, since: queued.since, sentAt: queued.at,
    ...(queued.stage === 'start_failed' ? { reason: queued.reason } : {}),
    ...(queued.stage === 'waiting_answer' ? { waiting: queued.waiting ?? 'answer' } : {}),
  };
}
