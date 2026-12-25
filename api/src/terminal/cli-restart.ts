import { hasLifecycleHooks } from '../cli-events/inbox.js';
import { activeTurnPhase, findActiveConversation, inTransition, type ManagedSession } from '../records/types.js';

// A conversation a terminal session's CLI became (cli-conversation.ts, ADR
// 0080) runs a CLI the user started, not Hestia: without the hook Hestia
// adds to its own launches (cli-events/), so its agent state is read off
// the screen. Restarting it the way Hestia continues a conversation — the
// same conversation, resumed with Hestia's launch settings — gives the full
// state (docs/specs/terminal-session.md「CLI 變成對話」stage 3). A CLI
// that exited on its own is continued that way already (「繼續」:
// transitions.ts continueConversation builds the resume
// with launch.ts buildLaunchCommand, which always adds the settings).
//
// Offered (the DTO's `restartForFullState`) while that CLI still runs, for
// a CLI that has such a hook (Claude Code), and only until the hook has
// written for this conversation (`agentHook`): then the CLI running is one
// Hestia started. Removing it: drop this file, the DTO field, the route
// (routes/sessions.ts sessions.restartCli) and the capability
// terminal_cli_restart; the conversation keeps running as it is.

/** Whether restarting this session's CLI through Hestia would give its full agent state. */
export function restartGivesFullState(session: ManagedSession): boolean {
  if (session.sessionKind === 'terminal' || session.status !== 'ready' || !session.provider) return false;
  if (inTransition(session)) return false;
  if (!hasLifecycleHooks(session.provider)) return false;
  const active = findActiveConversation(session);
  if (!active || active.endedAt || active.startReason !== 'terminal') return false;
  return !session.agentHook;
}

/** Whether the CLI is between turns, so leaving it now loses nothing: no reply going, no prompt waiting. */
export function cliIdleForRestart(session: ManagedSession): boolean {
  return (activeTurnPhase(session) ?? 'idle') === 'idle' && !session.pendingInteraction && (session.backgroundAgents ?? 0) === 0 && session.backgroundTurn !== true;
}
