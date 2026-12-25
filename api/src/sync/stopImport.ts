import { STOP_IMPORT_POLL_MS, STOP_IMPORT_TIMEOUT_MS } from '../config.js';
import * as registry from '../registry/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import { recordSessionEvent } from '../records/session-events.js';
import { activeTurnPhase } from '../records/types.js';
import { resolvedBinding } from './binding.js';
import { noticeCancelledAfterStop } from './cancelledSend.js';
import { withSessionLock } from './sessionLock.js';
import { applyTurnEffects } from './turnEffects.js';
import { nextTurn, turnStateOf } from './turnMachine.js';
import { readTurnChanges } from './turns.js';

// Run in the background after the stop button's Esc (routes/messages.ts
// /stop). That route unlocks the turn to idle right away, which also
// takes it out of polling/index.ts tick()'s reply polling — so without this, the
// interrupted turn would only get imported once the next send put it back to
// replying.
// Waits for the interrupted marker to close the turn (Claude writes it a
// moment after the key), falling back to whatever complete turn exists at
// the timeout (providers with no such marker). Backs off the moment a new
// send takes the turn back to replying: normal polling owns it then.
export async function importTurnsAfterStop(sessionId: string): Promise<void> {
  const deadline = Date.now() + STOP_IMPORT_TIMEOUT_MS;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, STOP_IMPORT_POLL_MS));
    const outcome = await withSessionLock(sessionId, async (): Promise<'done' | 'again'> => {
      const session = await registry.getSession(sessionId);
      if (!session || activeTurnPhase(session) !== 'idle') return 'done';
      const binding = resolvedBinding(session);
      if (!binding) return 'done';

      const changes = await readTurnChanges(binding);
      const timedOut = Date.now() >= deadline;
      // The interrupted reply is either a new turn or (stopped mid-reply after
      // an isMeta wake-up) the last stored one growing — see diffTurns.
      const latest = changes.newTurns.at(-1) ?? changes.grownLast;
      if (latest?.assistant.interrupted) {
        const { effects } = nextTurn(turnStateOf(session), { type: 'interrupted_reply', changes });
        await applyTurnEffects(session, binding.conversation, effects);
        await recordStopOutcome(sessionId, 'interrupted');
        return 'done';
      }
      // Stopped before anything was written: the CLI may have taken the
      // send back instead, its text in the box and no marker to wait for
      // (sync/cancelledSend.ts).
      const runtime = recordedRuntime(session, binding.conversation);
      if (await noticeCancelledAfterStop(session, binding.conversation, runtime, await binding.adapter.parseMessages(binding.file))) {
        await recordStopOutcome(sessionId, 'cancelled');
        return 'done';
      }
      if (latest && timedOut) {
        const { effects } = nextTurn(turnStateOf(session), { type: 'interrupted_reply', changes });
        await applyTurnEffects(session, binding.conversation, effects);
        await recordStopOutcome(sessionId, 'no_interrupt_seen');
        return 'done';
      }
      if (timedOut) {
        await recordStopOutcome(sessionId, 'no_interrupt_seen');
        return 'done';
      }
      return 'again';
    });
    if (outcome === 'done') return;
  }
}

// Whether the CLI wrote its interrupt for the stop button's key, or took
// the send back (cancelled). Without either it may well be still working
// (the key went to another screen); the turn is then taken up again by
// pollIdle once the transcript grows.
async function recordStopOutcome(sessionId: string, result: 'interrupted' | 'cancelled' | 'no_interrupt_seen'): Promise<void> {
  await recordSessionEvent({ sessionId, action: 'stop', result, source: 'app' });
}
