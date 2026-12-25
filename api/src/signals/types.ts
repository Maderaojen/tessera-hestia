import type { TranscriptState } from '../contract/sessions.js';
import type { SendStage as MessageStage } from '../contract/send-stages.js';

// The facts the core reads off a running CLI, as it reads them
// (docs/plans/chat-notices.md §2 「訊號」): told to
// whoever listens (signals/index.ts), kept by nobody here. Each is what the
// core already decided, said once more where it is decided; never a new
// reading. Only added to, as a module's port (ModuleHost.signals).

type SignalBase = {
  /** When the core saw it (the host's clock, ISO). */
  at: string;
  sessionId: string;
  conversationId: string | null;
  /** The CLI's runtime (RuntimeDriver.runtimeId), when the core knows it there. */
  runtimeId?: string | null;
};

/**
 * Where one send is on its way (sync/delivery.ts): typed in (`sent`); the
 * CLI seen starting its turn (`received`); its text found in the transcript
 * (`confirmed`); shown as possibly undelivered (`flagged`) or not any more
 * (`unflagged`); taken back by the CLI (`cancelled`); dismissed by the
 * person, or a terminal-typed one let go (`dismissed`); no longer tracked as
 * a `!` command the CLI doesn't record (`dropped`); after a paste, the CLI's
 * input box seen emptied (`pane_submitted`) or still holding it (`pane_held`);
 * Enter pressed again for it, its text still in the box with no user record
 * (`resubmitted`, sync/cancelledSend.ts).
 */
export type SendStage =
  | 'sent' | 'received' | 'confirmed' | 'flagged' | 'unflagged'
  | 'cancelled' | 'dismissed' | 'dropped' | 'pane_submitted' | 'pane_held' | 'resubmitted';

export type SendSignal = SignalBase & {
  type: 'send';
  stage: SendStage;
  /** The send's own time (OutgoingSend.at): what ties its stages together. */
  sentAt: string;
  text: string;
  /** A `!` shell command (contract/sessions.ts isBangCommand). */
  bang: boolean;
  /** A `/` command the CLI runs itself (never tracked, sync/delivery.ts recordSend). */
  slash: boolean;
  midReply?: boolean;
  /** The CLI runs `!` commands without recording them (TranscriptAdapter.unrecordedBangCommands). */
  unrecordedBang?: boolean;
  /** `sent` only: whether the delivery check tracks it at all. */
  tracked?: boolean;
  /** `sent` only: typed in the terminal, not sent from the app. */
  fromTerminal?: boolean;
  /** `pane_*` only: how many extra Enters it took. */
  enters?: number;
  /**
   * `cancelled` / `dismissed` by the take-back check (sync/cancelledSend.ts)
   * only: which of its paths decided (`stop`: after the app's stop button;
   * `terminal`: an idle pane while replying; `next_send`: the box before the
   * next send), the box text it read (trimmed, cut short), whether the
   * transcript had the send's user record then, whether the poller had
   * pressed Enter for it before, and whether the box could be emptied.
   */
  cancel?: { via: 'stop' | 'terminal' | 'next_send'; box: string | null; recorded: boolean | null; resubmitted: boolean; cleared: boolean };
};

/**
 * What the CLI waits on during a turn, when that changes: a tool's
 * permission or a question (`kind`), or nothing (`kind` null). `sample`:
 * the pane's last lines, for a screen no reading knows (`unrecognized`).
 */
export type InteractionSignal = SignalBase & {
  type: 'interaction';
  kind: 'tool_permission' | 'question' | null;
  promptId: string | null;
  unrecognized: boolean;
  sample?: string;
};

/**
 * The launch screen a CLI is stopped at (ADR 0046) as one of the core's
 * readings of it read it: the session's startup prompt (`startup`), the
 * launch guard's look (`guard`), a send held back because the CLI isn't at
 * its input box (`send`). `kind` null: none any more. `sample` for a screen
 * no catalog lists (`unlisted_menu`, `unknown`).
 */
export type LaunchScreenSignal = SignalBase & {
  type: 'launch_screen';
  via: 'startup' | 'guard' | 'send';
  kind: string | null;
  screenId: string | null;
  sample?: string;
};

/** The conversation's transcript lookup changed state (sync/binding.ts ensureBinding). */
export type TranscriptSignal = SignalBase & {
  type: 'transcript';
  from: TranscriptState;
  to: TranscriptState;
};

/**
 * The latest send's delivery state changed (contract SendDeliveryState,
 * sync/delivery.ts nextDeliveryState): `from`/`to` null for none (not
 * tracked, dismissed). What the chat shows, said once as it changes.
 */
export type DeliveryStateSignal = SignalBase & {
  type: 'delivery_state';
  sentAt: string;
  // A stage of the message's life (contract send-stages.ts): also the
  // ones before it is typed, while the host holds it (services/queuedSend.ts).
  from: MessageStage | null;
  to: MessageStage | null;
};

export type Signal = SendSignal | InteractionSignal | LaunchScreenSignal | TranscriptSignal | DeliveryStateSignal;
