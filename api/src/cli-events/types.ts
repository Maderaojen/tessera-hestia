// What a CLI says about its own turns, in Hestia's own terms. Each CLI's documented hooks are
// turned into these by its adapter (claude.ts); nothing past the adapter
// knows a hook's field names.

export type CliLifecycleKind =
  // A prompt reached the model: one the user sent, or one the CLI opened
  // itself (a subagent's hand-back, a scheduled prompt, a peer's message).
  | 'turn_started'
  // The model finished answering. `continued`: a stop hook had asked it to
  // go on, so this is the end of that continuation (the same turn).
  | 'turn_ended'
  // The turn ended on an API error (rate limit, overloaded …).
  | 'turn_failed'
  // A tool call waits on the user's approval.
  | 'awaiting_permission'
  // The CLI's session began (a launch, a resume, a /clear, a compaction).
  | 'session_started'
  // The CLI's session is over (exit, /clear, logout …).
  | 'session_ended';

export type CliLifecycleEvent = {
  kind: CliLifecycleKind;
  /** When the hook ran (ISO). */
  at: string;
  /** The prompt the turn answers; the same on a turn's start and every end. */
  promptId: string | null;
  continued: boolean;
  /** The reply as the CLI handed it over (turn_ended, turn_failed). */
  reply: string | null;
  /** Background work still running when the turn ended: it may wake the CLI again. */
  backgroundTasks: number;
  /** Why the session began or ended ('clear' for a /clear on both sides); null on a turn's events. */
  cause?: string | null;
  /** The tmux pane the CLI runs in, on session_started and session_ended; null when not told. */
  pane?: string | null;
};

export const isTurnEnd = (event: CliLifecycleEvent): boolean => event.kind === 'turn_ended' || event.kind === 'turn_failed';

/** An event of a turn (not of the session's start or end). */
export const isTurnEvent = (event: CliLifecycleEvent): boolean => event.kind !== 'session_started' && event.kind !== 'session_ended';
