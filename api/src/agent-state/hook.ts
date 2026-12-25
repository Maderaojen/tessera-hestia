import { isTurnEnd, type CliLifecycleEvent } from '../cli-events/types.js';
import type { AgentHookReading } from '../records/observations.js';

export type { AgentHookReading };

// What a CLI's hook last said of its turns, kept on the session record
// (records/observations.ts `agentHook`) so the agent state can be told from
// the record alone. From Hestia's own lifecycle events (cli-events/), which
// each CLI's adapter makes from its hook lines: nothing here knows a hook's
// field names.

const ms = (event: CliLifecycleEvent) => Date.parse(event.at);

/** The reading of one CLI session's events (oldest first); null when its hook never wrote. */
export function agentHookReading(events: readonly CliLifecycleEvent[]): AgentHookReading | null {
  let last: CliLifecycleEvent | null = null;
  for (const event of events) {
    // A permission request says nothing of whether the turn goes on: the
    // prompt itself is read with the transcript (pendingInteraction).
    if (event.kind === 'awaiting_permission' || event.kind === 'session_ended') continue;
    if (!last || ms(event) >= ms(last)) last = event;
  }
  if (!last) return null;
  if (last.kind === 'session_started') return { turn: 'none', at: last.at };
  if (last.kind === 'turn_started') return { turn: 'open', at: last.at };
  if (isTurnEnd(last)) return { turn: last.kind === 'turn_failed' ? 'failed' : 'ended', at: last.at };
  return null;
}

export function sameHookReading(a: AgentHookReading | null | undefined, b: AgentHookReading | null): boolean {
  return (a ?? null) === b || (!!a && !!b && a.turn === b.turn && a.at === b.at);
}
