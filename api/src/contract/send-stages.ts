// The stages of one message's life on the host, from the user's view
// (which lists the same ones — checked
// by api/test/contract/send-stages.test.ts). The transitions between them
// are data in api/src/sync/sendLifecycle.ts (SEND_TRANSITIONS).
//
// Held on the host before it is typed (session.queuedSend, capability
// send_queue): `starting` (its CLI not up yet), `waiting_answer` (stopped
// at a screen someone has to answer: its trust question, sign-in, a
// prompt, or one the host can't read), `start_failed` (the CLI didn't
// start, or ended before it took it: kept, with why, for 重試 / 換一個). Typed into the CLI: `awaiting`,
// then `confirmed`, `unconfirmed` or `cancelled` (docs/specs/send-delivery.md
// 「送達的狀態」). Only added to: a client reads a stage it doesn't know as none.
export const SEND_STAGES = ['starting', 'waiting_answer', 'awaiting', 'confirmed', 'unconfirmed', 'cancelled', 'start_failed'] as const;
export type SendStage = (typeof SEND_STAGES)[number];

/** The stages a message is still on the host in, not typed into the CLI yet. */
export const QUEUED_STAGES = ['starting', 'waiting_answer', 'start_failed'] as const satisfies readonly SendStage[];
export type QueuedStage = (typeof QUEUED_STAGES)[number];

/**
 * What a message at `waiting_answer` waits on (SendDeliveryState.waiting):
 * `answer`, a screen someone answers (its trust question, sign-in, a
 * prompt); `unknown_screen`, one the host can't read, no input box seen —
 * the user may have it typed anyway (仍要送出, event `forced`);
 * `input_box_text`, the CLI's input box holds other text (typed in the
 * terminal): it goes in by itself once that is cleared. Only added to: a
 * client reads one it doesn't know as `answer`.
 */
export const SEND_WAITS = ['answer', 'unknown_screen', 'input_box_text'] as const;
export type SendWait = (typeof SEND_WAITS)[number];

/** What moves a message from one stage to the next (SEND_TRANSITIONS). */
export const SEND_EVENTS = [
  'queued', 'typed', 'forced', 'screen_shown', 'screen_gone', 'launch_failed', 'cli_ended', 'relaunched', 'withdrawn',
  'evidence', 'grace_passed', 'busy_seen', 'taken_back', 'dismissed',
] as const;
export type SendEvent = (typeof SEND_EVENTS)[number];

// Every message this backend types itself and reads back (launch-guard/decide.ts,
// spawn/startup.ts, delegation/outbox.ts, session-mention/service.ts,
// continuity/handoff.ts): the transcript has shown what arrived by then, and a
// turn that starts or ends within it of the send isn't told from the send's own yet.
export const OWN_SEND_SLACK_MS = 3_000;
// One the transcript shows nothing of by then never arrived: typed again, or given up on.
export const MISSING_GIVE_UP_MS = 30_000;
