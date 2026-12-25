import type { SessionWorkspace } from '../contract/index.js';
import type { ActualPermissionModeState, PaneActivity, StartupPrompt } from './types.js';

/**
 * What a CLI's hook last said of its turns, as kept on the session record
 * for the agent state (agent-state/hook.ts makes it from the events).
 */
export type AgentHookReading = {
  /**
   * open: a turn started and hasn't ended; ended / failed: the last turn
   * ended (failed: on an API error); none: the CLI session began (a
   * launch, a resume, a /clear) and no turn has run since.
   */
  turn: 'open' | 'ended' | 'failed' | 'none';
  /** When the hook said it. */
  at: string;
};

// What the poller observes of a session's running CLI (polling/index.ts and
// sync/*), stored on its record (types.ts ManagedSession) so a restart and
// the clients see it too. Each is written only by its own observer, and
// only when it changes.
export type SessionObservations = {
  // What the CLI's own pane last looked like while replying (see
  // polling/replying-turn.ts's pollOne). Runtime observation only, never exposed as-is:
  // it just feeds the derived `activity`. Written only when it changes, and
  // reset to 'unknown' once the turn stops replying so a stale 'busy'
  // never outlives the turn it was observed in. Absent (older records)
  // means 'unknown'.
  paneActivity?: PaneActivity;
  // What the CLI's hook last said of its turns (agent-state/hook.ts), for
  // the agent state; written only when it changes. null or absent: no hook
  // wrote for this conversation (the state then comes from the transcript).
  agentHook?: AgentHookReading | null;
  // Absent on records written before start-up prompts were recognized.
  startupPrompt?: StartupPrompt | null;
  // How many of the CLI's own background subagents are still running
  // (sync/backgroundAgents.ts); written only when it changes. Deliberately
  // not part of the derived `activity`: nothing that waits on the turn
  // waits on these. Absent means none.
  backgroundAgents?: number;
  // The CLI is on a turn it started by itself (woken by a background
  // subagent's or task's result) while the app's turn is over
  // (sync/backgroundAgents.ts). Like backgroundAgents, not part of
  // `activity`. Absent means no.
  backgroundTurn?: boolean;
  // The next message the CLI itself suggests (Claude Code's dim ghost text
  // in its empty input box, sync/cliSuggestion.ts), while the turn is idle;
  // written only when it changes. Display only — nothing that decides
  // delivery or the turn reads it. Absent means none.
  cliSuggestion?: string | null;
  // The permission mode the running CLI is actually in, by its transcript,
  // and whether it differs from the launched one (sync/permissionMode.ts);
  // written only when either changes. Absent means not known.
  actualPermissionMode?: ActualPermissionModeState | null;
  // The model the running CLI last answered with, by its transcript
  // (sync/cliModel.ts); written only when it changes. Absent: not known.
  cliModel?: string | null;
  // The checkout the CLI works in (sync/workspace.ts); written only when it
  // changes. Absent on records written before it was looked at.
  workspace?: SessionWorkspace | null;
  // A terminal session's foreground program (terminal/command.ts), for the
  // lists and the header; written only when it changes. Absent or null:
  // not known yet.
  terminalCommand?: string | null;
  // Whether a terminal session's pane is asking for a password
  // (terminal/secret.ts); written only when it changes. Absent: no.
  terminalSecret?: boolean;
  // A terminal session's CLI has begun a conversation Hestia can't tell
  // for sure (terminal/cli-conversation.ts): the user may pick it. Written
  // only when it changes. Absent: no.
  terminalCliUnresolved?: boolean;
};
