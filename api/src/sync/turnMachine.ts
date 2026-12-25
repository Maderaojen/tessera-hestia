import { STUCK_HINT_MS } from '../config.js';
import { activeTurnPhase, type ManagedSession, type PaneActivity, type PendingInteraction, type TurnEndReason, type TurnPhase } from '../records/types.js';
import type { TurnChanges } from './turns.js';
import type { PastedTextMark } from '../records/pastedText.js';

// What nextTurn needs to know about the session. `phase` is null while the
// CLI lifecycle isn't 'ready' (idle / launching / dead): no turn exists then.
export type TurnState = {
  phase: TurnPhase | null;
  pendingToolUseId: string | null;
  lastError: string | null;
  // The stuck hint is showing (ManagedSession.stuckSince).
  stuck: boolean;
  paneActivity: PaneActivity;
};

export type TurnEvent =
  // Routes.
  // pastes: the parts of `text` sent as pasted text (records/pastedText.ts).
  | { type: 'send'; text: string; at: string; pastes?: PastedTextMark[] }
  | { type: 'stop' }
  | { type: 'manual_resume' }
  | { type: 'runtime_left_ready' }
  // Poller observations. Each is only raised once its own gate (stability,
  // pane idle clock, freshness of a terminal message …) has passed.
  // A real user message typed straight into the pane whose reply isn't done.
  | { type: 'terminal_message'; text: string; at: string }
  // The transcript ends on a turn a person opened that is still being
  // written, after the app had ended its own (a stop the CLI didn't take, a
  // pane misread as idle). `message`: that turn's message when it was never
  // recorded as sent (typed in the terminal), else null.
  | { type: 'open_turn'; message: { text: string; at: string } | null }
  // A pending tool_use the pane also shows as a prompt (or the pane couldn't
  // be read, in which case the transcript alone decides).
  | { type: 'permission_prompt'; interaction: PendingInteraction }
  // This poll found no confirmed prompt.
  | { type: 'prompt_gone' }
  // The pane sampled while replying.
  | { type: 'pane_observed'; activity: PaneActivity }
  // A tick that doesn't sample the pane (anything but replying): whatever
  // it last saw belongs to a turn that is over.
  | { type: 'pane_unsampled' }
  // The transcript watch while replying: did the file change since the last
  // poll, and how long has everything been quiet.
  | { type: 'transcript_watch'; changed: boolean; quietMs: number; paneActivity: PaneActivity }
  // The transcript has gone quiet. turnComplete: the adapter's structural
  // signal (null: it can't tell). paneIdleLongEnough: the pane has shown the
  // CLI's input box continuously for PANE_IDLE_FINALIZE_MS.
  // awaitedLanded: the turn of the latest send is in the transcript (sync/turns.ts awaitedTurnLanded).
  // turnOpen: the transcript ends on a turn still going (TranscriptAdapter.openTurnAtEnd);
  // while idle, what it has written so far is imported all the same.
  | { type: 'transcript_settled'; turnComplete: boolean | null; paneIdleLongEnough: boolean; awaitedLanded: boolean; changes: TurnChanges; turnOpen?: boolean }
  // The CLI's hook said the turn ended (cli-events/ turnView): over, whatever
  // the transcript and the pane show. at: when it said so; changes: what the
  // transcript has of it so far (the rest is imported as it is written,
  // like any turn while idle). Also while idle: the end of a turn the app
  // had ended on a guess, or of the CLI's own turn, noted for the
  // turn-ended watch.
  | { type: 'cli_turn_ended'; at: string; changes: TurnChanges }
  // The transcript changed while replying (sync/transcriptWatch.ts), not yet
  // quiet: what is written so far shows; whether the turn is over is left
  // to transcript_settled.
  | { type: 'transcript_written'; changes: TurnChanges }
  // After a stop: the interrupted reply is in the transcript (or the wait
  // for its marker timed out).
  | { type: 'interrupted_reply'; changes: TurnChanges }
  // The CLI took back the latest send before any reply: an Esc (the stop
  // button, the terminal, the control keys) while nothing was written yet
  // puts its text back into the CLI's input box (sync/cancelledSend.ts).
  // offer: it was the app's send, so it is offered back to the user; one
  // typed in the terminal is left where it is.
  | { type: 'send_cancelled'; text: string; at: string; offer: boolean };

// Plain data; sync/turnEffects.ts applyTurnEffects performs them.
export type TurnEffect =
  // Writes turnPhase — the only thing that ever changes it. endedBy: on a
  // move to idle, what said the turn was over (records/types.ts TurnEndReason).
  | { kind: 'enter_phase'; phase: TurnPhase; endedBy?: TurnEndReason }
  // fromTerminal: typed in the terminal, not sent by the app.
  | { kind: 'record_sent'; at: string; text: string; fromTerminal?: true; pastes?: PastedTextMark[] }
  // The send at `at` never reached the CLI's conversation (send_cancelled).
  | { kind: 'record_cancelled'; at: string; text: string; offer: boolean }
  | { kind: 'import_turns'; changes: TurnChanges }
  | { kind: 'set_pending'; interaction: PendingInteraction }
  | { kind: 'clear_pending' }
  | { kind: 'set_stuck_hint' }
  | { kind: 'clear_stuck_hint' }
  // Clears whatever is shown: lastError and the stuck hint.
  | { kind: 'clear_last_error' }
  | { kind: 'set_pane_activity'; value: PaneActivity }
  // The watched turn is over: its stability and pane idle clocks restart.
  | { kind: 'restart_turn_watch' }
  // The CLI's hook said a turn ended at `at` (ManagedSession.cliTurnEndedAt).
  | { kind: 'note_cli_turn_end'; at: string };

export type TurnResult = { phase: TurnPhase | null; effects: TurnEffect[] };

export function turnStateOf(
  session: Pick<ManagedSession, 'status' | 'turnPhase' | 'pendingInteraction' | 'lastError' | 'stuckSince' | 'paneActivity'>,
): TurnState {
  return {
    phase: activeTurnPhase(session),
    pendingToolUseId: session.pendingInteraction?.toolUseId ?? null,
    lastError: session.lastError,
    stuck: !!session.stuckSince,
    paneActivity: session.paneActivity ?? 'unknown',
  };
}

// A reply that's over: import what's there and unlock.
const finishTurn = (endedBy: TurnEndReason): TurnEffect[] => [
  { kind: 'restart_turn_watch' },
  { kind: 'enter_phase', phase: 'idle', endedBy },
  { kind: 'clear_last_error' },
  { kind: 'set_pane_activity', value: 'unknown' },
];

// The user ended the turn (stop, manual unlock): no reply to wait for.
const unlockTurn = (endedBy: TurnEndReason): TurnEffect[] => [
  { kind: 'enter_phase', phase: 'idle', endedBy }, { kind: 'clear_pending' }, { kind: 'clear_last_error' },
];

// The transition table of docs/decisions/0007-session-state-machine.md §2. Every
// combination not handled below leaves the phase alone and does nothing.
export function nextTurn(current: TurnState, event: TurnEvent): TurnResult {
  const { phase } = current;
  const stay: TurnResult = { phase, effects: [] };

  switch (event.type) {
    case 'send':
      // Accepted in every phase, not only idle: the composer is deliberately
      // never gated on our own readiness detection (see routes/messages.ts).
      return {
        phase: 'replying',
        effects: [
          { kind: 'enter_phase', phase: 'replying' },
          { kind: 'record_sent', at: event.at, text: event.text, ...(event.pastes?.length ? { pastes: event.pastes } : {}) },
        ],
      };

    case 'terminal_message':
      if (phase !== 'idle') return stay;
      return {
        phase: 'replying',
        effects: [
          { kind: 'enter_phase', phase: 'replying' },
          { kind: 'record_sent', at: event.at, text: event.text, fromTerminal: true },
          { kind: 'clear_last_error' },
        ],
      };

    case 'open_turn':
      if (phase !== 'idle') return stay;
      return {
        phase: 'replying',
        effects: [
          { kind: 'enter_phase', phase: 'replying' },
          ...(event.message ? [{ kind: 'record_sent' as const, at: event.message.at, text: event.message.text, fromTerminal: true as const }] : []),
          { kind: 'clear_last_error' },
        ],
      };

    case 'permission_prompt':
      if (phase !== 'replying' && phase !== 'awaiting_approval') return stay;
      // Arrow-key navigation within an open menu keeps the same tool_use
      // pending; re-publishing an identical card every tick is just noise.
      if (phase === 'awaiting_approval' && current.pendingToolUseId === event.interaction.toolUseId) return stay;
      return {
        phase: 'awaiting_approval',
        effects: [
          { kind: 'restart_turn_watch' },
          { kind: 'enter_phase', phase: 'awaiting_approval' },
          { kind: 'set_pending', interaction: event.interaction },
          { kind: 'clear_last_error' },
          { kind: 'set_pane_activity', value: 'unknown' },
        ],
      };

    case 'prompt_gone':
      if (phase !== 'awaiting_approval') return stay;
      return { phase: 'replying', effects: [{ kind: 'enter_phase', phase: 'replying' }, { kind: 'clear_pending' }] };

    case 'pane_observed':
      if (phase !== 'replying' || event.activity === current.paneActivity) return stay;
      return { phase, effects: [{ kind: 'set_pane_activity', value: event.activity }] };

    case 'pane_unsampled':
      if (phase === 'replying' || current.paneActivity === 'unknown') return stay;
      return { phase, effects: [{ kind: 'set_pane_activity', value: 'unknown' }] };

    case 'transcript_watch':
      if (phase !== 'replying') return stay;
      if (event.changed && current.stuck) return { phase, effects: [{ kind: 'clear_stuck_hint' }] };
      // Only a hint, and never over an error already shown.
      if (!current.stuck && !current.lastError && event.quietMs >= STUCK_HINT_MS && event.paneActivity !== 'busy') {
        return { phase, effects: [{ kind: 'set_stuck_hint' }] };
      }
      return stay;

    case 'transcript_settled':
      if (phase === 'idle') {
        // A turn still going shows as it is written, whoever opened it.
        if ((event.turnComplete === false && !event.turnOpen) || !hasTurnChanges(event.changes)) return stay;
        return { phase, effects: [{ kind: 'import_turns', changes: event.changes }] };
      }
      if (phase !== 'replying') return stay;
      {
        const imports: TurnEffect[] = [{ kind: 'import_turns', changes: event.changes }];
        // Over when the transcript says so (or can't say, and quiescence
        // stands in while the pane isn't visibly busy) once the reply being
        // waited on has landed — not on an earlier turn growing — or when a
        // transcript that never says "done" (e.g. a tool interrupted before
        // its tool_result) is settled by the pane.
        const over = event.turnComplete === false
          ? event.paneIdleLongEnough
          : event.awaitedLanded && (event.turnComplete === true || current.paneActivity !== 'busy');
        if (over) {
          const endedBy: TurnEndReason = event.turnComplete === true ? 'transcript' : event.turnComplete === null ? 'quiescence' : 'pane';
          return { phase: 'idle', effects: [...finishTurn(endedBy), ...imports] };
        }
        // Still replying: what is written so far shows already (a CLI's
        // progress notes, text between tool calls), and keeps growing in place.
        return hasTurnChanges(event.changes) ? { phase, effects: imports } : stay;
      }

    case 'cli_turn_ended': {
      if (phase === null) return stay;
      const noted: TurnEffect = { kind: 'note_cli_turn_end', at: event.at };
      const imports: TurnEffect[] = hasTurnChanges(event.changes) ? [{ kind: 'import_turns', changes: event.changes }] : [];
      if (phase === 'idle') return { phase, effects: [noted, ...imports] };
      // A prompt left showing is over with the turn. Clearing it writes the
      // conversation, which an import can't carry: the import then waits
      // for the next idle poll, like any turn's late lines.
      if (current.pendingToolUseId !== null) return { phase: 'idle', effects: [...finishTurn('hook'), { kind: 'clear_pending' }, noted] };
      return { phase: 'idle', effects: [...finishTurn('hook'), noted, ...imports] };
    }

    case 'transcript_written':
      if (phase !== 'replying' || !hasTurnChanges(event.changes)) return stay;
      return { phase, effects: [{ kind: 'import_turns', changes: event.changes }] };

    case 'interrupted_reply':
      if (phase !== 'idle' || !hasTurnChanges(event.changes)) return stay;
      return { phase, effects: [{ kind: 'import_turns', changes: event.changes }] };

    case 'send_cancelled': {
      if (phase === null) return stay;
      const record: TurnEffect = { kind: 'record_cancelled', text: event.text, at: event.at, offer: event.offer };
      // After a stop the turn is over already; only the send is left to settle.
      if (phase === 'idle') return { phase, effects: [record] };
      return {
        phase: 'idle',
        effects: [
          { kind: 'restart_turn_watch' },
          { kind: 'enter_phase', phase: 'idle', endedBy: 'cancelled' },
          { kind: 'clear_pending' },
          { kind: 'clear_last_error' },
          { kind: 'set_pane_activity', value: 'unknown' },
          record,
        ],
      };
    }

    case 'stop':
    case 'manual_resume':
      if (phase !== 'replying' && phase !== 'awaiting_approval') return stay;
      return { phase: 'idle', effects: unlockTurn(event.type) };

    case 'runtime_left_ready': {
      // No enter_phase: with the CLI not 'ready' there is no turn whatever
      // turnPhase holds, and the next entry into 'ready' starts it over (see
      // registry/index.ts lifecycleTransition). Only what the ended turn left
      // behind is cleared; a lifecycle error message in lastError is kept.
      const effects: TurnEffect[] = [];
      if (current.pendingToolUseId !== null) effects.push({ kind: 'clear_pending' });
      if (current.stuck) effects.push({ kind: 'clear_stuck_hint' });
      if (current.paneActivity !== 'unknown') effects.push({ kind: 'set_pane_activity', value: 'unknown' });
      return { phase: 'idle', effects };
    }
  }
}

/** The transcript brought something: a new turn, or the last one grown. */
export function hasTurnChanges(changes: TurnChanges): boolean {
  return changes.newTurns.length > 0 || changes.grownLast !== null;
}
