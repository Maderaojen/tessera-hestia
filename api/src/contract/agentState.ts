import type { SessionActivity } from './sessions.js';

// What the agent in a session is doing, in the one set every CLI is put
// into (ADR 0078 §2). The backend reads it from
// each CLI's own structured record — its hook, else its transcript — and
// from the screen only as a marked fallback; when neither tells, the state
// is 'unknown', never a guess. Every place that shows it (the list's row,
// the chat's title, the status bar, the terminal button, notifications)
// reads this set and its one set of words (common.state.agent.*).

/** The states, in the order a legend lists them (most to act on first). */
export const AGENT_STATES = ['waiting_for_you', 'stuck', 'working', 'done', 'idle', 'unknown'] as const;

/**
 * - working: on a turn (or the CLI's own background work)
 * - waiting_for_you: a prompt on its screen waits on an answer (a permission, a question, a launch screen)
 * - stuck: its turn failed (an API error) or it made no progress for a long while
 * - done: its last turn is over and nothing was sent since
 * - idle: running, no turn yet (just launched, cleared) or the last one was stopped
 * - unknown: nothing that tells could be read
 */
export type AgentState = (typeof AGENT_STATES)[number];

/**
 * Where the state was read from: the CLI's own hook, its transcript (its
 * own record, a structured but internal format), Hestia's own action (a
 * send it typed, a stop), or the screen — the fallback for a CLI with
 * neither, said as such. 'none': an older backend that didn't say.
 */
export type AgentStateSource = 'hook' | 'transcript' | 'app' | 'screen' | 'none';

export type AgentStateReading = { state: AgentState; source: AgentStateSource };

type Readable = { activity: SessionActivity; agentState?: AgentStateReading | null; backgroundAgents?: number; backgroundTurn?: boolean };

/**
 * A session's agent state as a client reads it: the backend's `agentState`,
 * or for a backend before it, its `activity` put into the same set (an idle
 * one can't say done from idle: 'idle'). null while no CLI runs — the
 * session's activity (ended, starting, not_started) says why.
 */
export function agentStateOf(session: Readable): AgentStateReading | null {
  if (session.agentState !== undefined) return session.agentState;
  const none = (state: AgentState): AgentStateReading => ({ state, source: 'none' });
  switch (session.activity) {
    case 'busy': return none('working');
    case 'awaiting_approval': return none('waiting_for_you');
    case 'stalled': return none('stuck');
    case 'idle': return none((session.backgroundAgents ?? 0) > 0 || session.backgroundTurn === true ? 'working' : 'idle');
    default: return null;
  }
}
