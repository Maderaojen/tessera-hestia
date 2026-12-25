import type { AgentStateReading } from '../contract/agentState.js';
import { activeTurnPhase, findActiveConversation, type ManagedSession } from '../records/types.js';

// A session's agent state (contract/agentState.ts) from what Hestia already
// keeps of it, by priority — the first rule that holds wins. Only Hestia's
// own types are read here: each CLI's hook lines, transcript records and
// screens are turned into them by its own adapter (cli-events/<cli>.ts,
// providers/<cli>.ts), so a new CLI only needs those.
//
//   1. no CLI running (ended, not started, starting, a /clear) → null
//   2. a prompt waiting on an answer → waiting_for_you
//   3. no progress for a long while → stuck
//   4. the CLI's own background work while its turn is over → working
//   5. the CLI's hook, when it has one → working / stuck (failed) / done / idle
//   6. otherwise the turn as the transcript and Hestia's sends tell it; the
//      screen only for a turn nothing structured has told yet, and said so;
//      a screen that shows neither working nor resting is 'unknown'
//
// The screen never decides a state on its own beyond (6): a launch screen
// and a prompt are read from it for a CLI that has no other way (their
// source says 'screen').

export type AgentStateInput = Pick<ManagedSession,
  | 'status' | 'provider' | 'turnPhase' | 'clearPending' | 'stuckSince' | 'paneActivity' | 'startupPrompt'
  | 'pendingInteraction' | 'backgroundAgents' | 'backgroundTurn' | 'turnEndedBy'
  | 'conversations' | 'activeConversationId' | 'lastUserMessageAt' | 'agentHook'
>;

/**
 * screenReadable: the CLI's adapter reads its screen for busy and idle
 * (paneShowsBusy); now: for the first look after a send.
 */
export type AgentStateContext = { screenReadable: boolean; now: number };

/** How long after a send the screen isn't looked at yet: one poll or two. */
export const FIRST_LOOK_MS = 5_000;

export function deriveAgentState(session: AgentStateInput, context: AgentStateContext): AgentStateReading | null {
  if (session.status !== 'ready' || !session.provider || session.clearPending) return null;
  if (session.startupPrompt) return { state: 'waiting_for_you', source: 'screen' };
  const phase = activeTurnPhase(session);
  if (phase === 'awaiting_approval') {
    // A prompt the API read off the screen has a "pane…" id (sync/interaction.ts).
    const fromScreen = session.pendingInteraction?.toolUseId.startsWith('pane') ?? false;
    return { state: 'waiting_for_you', source: fromScreen ? 'screen' : 'transcript' };
  }
  // The stuck hint: the transcript quiet past STUCK_HINT_MS while a turn goes.
  if (session.stuckSince) return { state: 'stuck', source: 'transcript' };
  if (phase === 'idle' && ((session.backgroundAgents ?? 0) > 0 || session.backgroundTurn === true)) {
    return { state: 'working', source: 'transcript' };
  }
  const hook = session.agentHook;
  if (hook) {
    if (hook.turn === 'open') return { state: 'working', source: 'hook' };
    if (hook.turn === 'failed') return { state: 'stuck', source: 'hook' };
    // Sent, and the hook hasn't told the turn's start yet.
    if (phase === 'replying') return { state: 'working', source: 'app' };
    return { state: hook.turn === 'ended' ? 'done' : 'idle', source: 'hook' };
  }
  if (phase === 'replying') {
    // No screen to read: the turn the send (or the transcript) opened, and
    // nothing has ended it yet.
    if (!context.screenReadable) return { state: 'working', source: 'app' };
    // The fallback for a CLI with no hook: its own working or resting look.
    if (session.paneActivity === 'busy') return { state: 'working', source: 'screen' };
    if (session.paneActivity === 'idle') return { state: 'done', source: 'screen' };
    // Read, but it shows neither (a panel open, the view scrolled back):
    // not known — except just after a send, before the first look.
    const sentAt = Date.parse(session.lastUserMessageAt ?? '');
    if (!Number.isNaN(sentAt) && context.now - sentAt < FIRST_LOOK_MS) return { state: 'working', source: 'app' };
    return { state: 'unknown', source: 'screen' };
  }
  switch (session.turnEndedBy) {
    case 'hook': return { state: 'done', source: 'hook' };
    case 'transcript':
    case 'quiescence': return { state: 'done', source: 'transcript' };
    case 'pane': return { state: 'done', source: 'screen' };
    case 'stop':
    case 'cancelled':
    case 'manual_resume': return { state: 'idle', source: 'app' };
    default: {
      // Before turnEndedBy was recorded, or no turn yet in this conversation.
      const turns = findActiveConversation(session)?.turns.length ?? 0;
      return turns > 0 ? { state: 'done', source: 'transcript' } : { state: 'idle', source: 'app' };
    }
  }
}
