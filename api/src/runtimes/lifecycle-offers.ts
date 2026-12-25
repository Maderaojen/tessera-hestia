import type { ErrorCode, ErrorParams } from '../contract/errors.js';
import type { LifecycleOffer, SessionLifecycleOffers } from '../contract/sessions.js';
import { t } from '../i18n/index.js';
import { type ConversationSegment, type ManagedSession, findActiveConversation, inTransition } from '../records/types.js';
import { conversationResumeBlocked } from './conversation-blocks.js';
import { recordedRuntime } from './resolve.js';

// The one place that decides whether a session's lifecycle actions —
// continue a conversation, start a new one, end the tmux — are offered now. The session
// DTO sends its answer (`offers`), and the services that do them
// (services/transitions.ts continueConversation and clearAndRelaunch,
// services/sessions.ts closeSession, the registry's claim) refuse by the
// same answer, so what the app shows and what the API accepts can't drift.
// Static facts of the record only: what the pane shows right now, whether
// the saved profile still runs and the transcript is still on disk are the
// service's to find out when it is asked.
//
// Not to be imported around this file: conversationResumeBlocked is only
// read here (api/eslint/module-boundaries.js LIFECYCLE_INTERNALS).

/**
 * An offer with the text and code a refusal by it carries. `about`: whether
 * it is about the conversation itself (it can never be continued as it is)
 * or the session's passing state — only the first went into the deprecated
 * `resumeBlocked` (session-dto/index.ts).
 */
export type LifecycleDecision =
  | { state: 'ready' }
  | { state: 'confirm'; reason: 'leave_running' }
  | { state: 'blocked'; code: ErrorCode; message: string; params?: ErrorParams; about: 'conversation' | 'session' }
  | { state: 'hidden'; code: ErrorCode; message: string; params?: ErrorParams; about: 'conversation' | 'session' };

// terminal/session.ts isTerminalSession, read off the record here: terminal/
// sits above runtimes/ (test/import-graph.test.ts).
const isTerminalSession = (session: ManagedSession): boolean => session.sessionKind === 'terminal';

const READY: LifecycleDecision = { state: 'ready' };
const LEAVE_RUNNING: LifecycleDecision = { state: 'confirm', reason: 'leave_running' };
const blocked = (code: ErrorCode, message: string, params?: ErrorParams, about: 'conversation' | 'session' = 'session'): LifecycleDecision => (
  { state: 'blocked', code, message, ...(params ? { params } : {}), about }
);
const hidden = (code: ErrorCode, message: string, params?: ErrorParams, about: 'conversation' | 'session' = 'session'): LifecycleDecision => (
  { state: 'hidden', code, message, ...(params ? { params } : {}), about }
);

/** Whether the decision lets the action go ahead (asked first or not). */
export function offered(decision: LifecycleDecision): decision is Extract<LifecycleDecision, { state: 'ready' | 'confirm' }> {
  return decision.state === 'ready' || decision.state === 'confirm';
}

/** The offer as the DTO sends it: no text, no code for what isn't shown. */
export function toOffer(decision: LifecycleDecision): LifecycleOffer {
  switch (decision.state) {
    case 'ready': return { state: 'ready' };
    case 'confirm': return { state: 'confirm', reason: decision.reason };
    case 'blocked': return { state: 'blocked', code: decision.code, ...(decision.params ? { params: decision.params } : {}) };
    case 'hidden': return { state: 'hidden' };
  }
}

// Another launch, /clear, switch or an old in-flight recovery holds the
// tmux. `pending` says which, for a client to word.
function transitionInProgress(session: ManagedSession): LifecycleDecision | null {
  const pending = session.clearPending
    ? (session.clearPending.targetConversationId ? 'switch' : 'new_conversation')
    : inTransition(session) ? 'starting' : null;
  return pending ? blocked('transition_in_progress', t('session.transition.inProgress'), { pending }) : null;
}

// The CLI of the session's active conversation runs in its tmux now.
function cliRunning(session: ManagedSession): boolean {
  return session.status !== 'dead' && session.provider !== null;
}

function isRunningConversation(session: ManagedSession, conversation: ConversationSegment): boolean {
  return conversation.id === session.activeConversationId && !conversation.endedAt && session.status !== 'dead';
}

/**
 * Continuing `conversation` in its session's tmux. `restart`: the
 * conversation running now, ended and resumed again the way Hestia launches
 * it (terminal/cli-restart.ts) — the one case continuing the running
 * conversation is offered.
 */
export function continueDecision(session: ManagedSession, conversation: ConversationSegment, options: { restart?: boolean } = {}): LifecycleDecision {
  if (isTerminalSession(session)) return hidden('terminal_session_no_cli', 'a terminal session runs no CLI of the app');
  // A closed branch line or delegate (收掉): its folder is gone, so there is
  // nothing to resume in; only its record is left.
  if (session.spawnClosedAt) return hidden('not_recoverable', 'this session was closed; only its record is left');
  const busy = transitionInProgress(session);
  if (busy) return busy;
  // A launch screen kept past its CLI's end is where this one stopped.
  const stoppedAtLaunchScreen = session.status === 'dead' && !!session.startupPrompt && conversation.id === session.activeConversationId;
  const resume = conversationResumeBlocked(conversation, { stoppedAtLaunchScreen });
  if (resume) return blocked(resume.code, resume.message, resume.params, 'conversation');
  const running = isRunningConversation(session, conversation);
  if (running && !options.restart) return blocked('conversation_running', t('session.transition.conversationRunning'));
  if (!running && options.restart) return hidden('restart_not_offered', t('session.transition.restartNotOffered'));
  // The ended tmux's own conversation: what the session recorded of the CLI
  // it ran has to be this conversation's, or resuming it would bind the
  // wrong one.
  if (conversation.id === session.activeConversationId && session.status === 'dead' && session.provider && (
    conversation.provider !== session.provider || conversation.providerSessionId !== session.providerSessionId
    || conversation.launchProfile?.provider !== session.provider
  )) return blocked('recovery_record_incomplete', t('session.transition.recoveryRecordIncomplete'), undefined, 'conversation');
  return cliRunning(session) ? LEAVE_RUNNING : READY;
}

/**
 * Continuing the session's active conversation (the sidebar's 繼續, POST
 * /recover): as continueDecision, not offered while that conversation runs.
 */
export function continueActiveDecision(session: ManagedSession): LifecycleDecision {
  const active = findActiveConversation(session);
  if (!active) return hidden('not_recoverable', 'this session has no conversation to continue');
  if (isRunningConversation(session, active)) return hidden('conversation_running', t('session.transition.conversationRunning'));
  return continueDecision(session, active);
}

/** 建立新對話 (/clear): the running CLI exits and a fresh one starts from the same profile. */
export function newConversationDecision(session: ManagedSession): LifecycleDecision {
  if (isTerminalSession(session)) return hidden('terminal_session_no_cli', 'a terminal session runs no CLI of the app');
  const active = findActiveConversation(session);
  const runtime = active ? recordedRuntime(session, active) : undefined;
  // A CLI whose exit isn't verified can't be restarted safely, ever.
  if (runtime && runtime.buildExitPlan().status !== 'supported') return hidden('clear_exit_unverified', t('session.transition.clearExitUnverified'));
  if (session.status === 'dead') return blocked('session_dead', 'session is dead');
  const busy = transitionInProgress(session);
  if (busy) return busy;
  if (!active || !session.provider || session.status === 'idle') return hidden('no_active_conversation', 'no active CLI conversation is bound to this tmux session');
  const profile = active.launchProfile;
  if (!runtime || !profile || profile.provider !== session.provider || runtime.provider !== session.provider) {
    return hidden('clear_profile_missing', t('session.transition.clearProfileMissing'));
  }
  // Anything typed now would be eaten by the screen: its Enter answers it.
  if (session.startupPrompt) return blocked('startup_prompt_pending', t('session.transition.startupPromptPending'));
  if (session.pendingInteraction) return blocked('interaction_pending', t('session.transition.interactionPending'));
  return LEAVE_RUNNING;
}

/** 結束工作階段: ends the tmux, asking its CLI to exit first. */
export function closeDecision(session: ManagedSession): LifecycleDecision {
  if (session.status === 'dead') return hidden('session_dead', 'session is dead');
  const busy = transitionInProgress(session);
  if (busy) return busy;
  return cliRunning(session) ? LEAVE_RUNNING : READY;
}

/** What the session DTO sends: every lifecycle offer of the session. */
export function lifecycleOffers(session: ManagedSession): SessionLifecycleOffers {
  return {
    continueActive: toOffer(continueActiveDecision(session)),
    newConversation: toOffer(newConversationDecision(session)),
    close: toOffer(closeDecision(session)),
  };
}
