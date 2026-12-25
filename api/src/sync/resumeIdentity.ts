import { RESUME_IDENTITY_TIMEOUT_MS } from '../config.js';
import { launchScreenAction, screenName } from '../runtimes/launch-screen-policy.js';
import { answerLaunchScreen, isShownScreen, readLaunchScreen, type LaunchScreen } from '../runtimes/launch-screen.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import type { ConversationSegment, ManagedSession } from '../records/types.js';
import { requestRuntimeExit } from './exit.js';
import { t, type MessageKey } from '../i18n/index.js';

// A resumed conversation is reopened in place: its turns stay and later
// ones are appended, so the CLI that came up must be holding exactly that
// conversation. A runtime whose id is pinned on the command line (Claude)
// can't come up on another one. One whose identity is only observed after
// start (Codex) can — the thread may still be open elsewhere, and the CLI
// then shows a menu instead, where anything typed is read as keys — so
// until it is seen holding that very conversation the resume does not
// count, and the app sends nothing into the pane (it stays in transition).

export type ResumeIdentityVerdict =
  | { verdict: 'confirmed' }
  // message: what the user should know meanwhile, or null.
  | { verdict: 'waiting'; message: string | null }
  // The CLI was already asked to leave; the attempt is to be failed with this.
  | { verdict: 'failed'; message: string };

// What the session's last error says, by key (resolved when written).
export const RESUME_CONFLICT_MESSAGE = 'session.resume.conflict' satisfies MessageKey;
export const RESUME_MISMATCH_MESSAGE = 'session.resume.mismatch' satisfies MessageKey;
export const RESUME_UNCONFIRMED_MESSAGE = 'session.resume.unconfirmed' satisfies MessageKey;
export const RESUME_STARTUP_PROMPT_MESSAGE = 'session.resume.startupPrompt' satisfies MessageKey;

/**
 * One look at a just-started resume. Called by the poller only once the
 * CLI's process is confirmed alive in the pane. `dispatchedAt`: when the
 * resume command was sent, for the timeout.
 */
export async function settleResumedIdentity(input: {
  session: ManagedSession;
  runtime: RuntimeDriver;
  conversation: ConversationSegment;
  dispatchedAt: string | null;
  now?: number;
}): Promise<ResumeIdentityVerdict> {
  const { session, runtime, conversation } = input;
  if (runtime.identity.kind !== 'observed_after_start') return { verdict: 'confirmed' };
  const expected = conversation.providerSessionId?.toLowerCase();
  const profile = conversation.launchProfile;
  if (!expected || !profile) return leave(session, runtime, t(RESUME_UNCONFIRMED_MESSAGE));

  // Through Codex's daemon (profile.attach) the daemon held the thread
  // before this CLI started, so its lock alone proves nothing about this
  // pane: the resume counts only once the CLI is past its start-up screens
  // at its own input box. Without -c its update menu may come first: it is
  // skipped the way its catalog entry says (the menu's own key), nothing typed.
  if (profile.attach) {
    let screen: string | null = null;
    try { screen = await multiplexer.readScreen(session.tmuxName); } catch { /* judged on the next poll */ }
    const shown = screen === null ? null : readLaunchScreen(runtime, screen);
    const verdict = await actOnScreen(session, runtime, shown);
    if (verdict) return verdict;
    if (shown?.kind !== 'input_ready') {
      const waited = (input.now ?? Date.now()) - Date.parse(input.dispatchedAt ?? '');
      if (Number.isFinite(waited) && waited >= RESUME_IDENTITY_TIMEOUT_MS) return leave(session, runtime, t(RESUME_UNCONFIRMED_MESSAGE));
      return { verdict: 'waiting', message: null };
    }
  }

  const pid = await multiplexer.runtimePid(session.tmuxName, runtime.processIdentity);
  if (pid !== null) {
    const observation = await runtime.identity.observe({ pid, profile, startedAt: conversation.startedAt, expected });
    if (observation.status === 'resolved') {
      if (observation.providerSessionId.toLowerCase() !== expected) return leave(session, runtime, t(RESUME_MISMATCH_MESSAGE));
      // Holding it behind a start-up screen (Agy's trust prompt) isn't
      // being at its box yet: that screen is handled first, since anything
      // typed now would land in it.
      if (runtime.identity.holdsBeforeLaunchScreens && runtime.launchScreens?.length) {
        let screen: string | null = null;
        try { screen = await multiplexer.readScreen(session.tmuxName); } catch { /* judged on the next poll */ }
        const verdict = screen === null ? { verdict: 'waiting' as const, message: null } : await actOnScreen(session, runtime, readLaunchScreen(runtime, screen));
        if (verdict) return verdict;
      }
      return { verdict: 'confirmed' };
    }
  }

  let pane: string | null = null;
  try { pane = await multiplexer.readScreen(session.tmuxName); } catch { /* judged on the next poll */ }
  const verdict = await actOnScreen(session, runtime, pane === null ? null : readLaunchScreen(runtime, pane));
  if (verdict) return verdict;
  const age = (input.now ?? Date.now()) - Date.parse(input.dispatchedAt ?? '');
  if (Number.isFinite(age) && age >= RESUME_IDENTITY_TIMEOUT_MS) return leave(session, runtime, t(RESUME_UNCONFIRMED_MESSAGE));
  return { verdict: 'waiting', message: null };
}

// A launch screen on the pane, handled as runtimes/launch-screen-policy.ts says for
// a resume; null when there is none. Nothing is ever typed into it: an
// answer or a leave goes the way its catalog entry says.
async function actOnScreen(session: ManagedSession, runtime: RuntimeDriver, shown: LaunchScreen | null): Promise<ResumeIdentityVerdict | null> {
  if (!isShownScreen(shown)) return null;
  const action = launchScreenAction(shown.kind, 'resume');
  switch (action.do) {
    case 'answer':
      await answerLaunchScreen(terminalOf(session.tmuxName), runtime, shown.kind, action.choice).catch(() => 'unsure' as const);
      return { verdict: 'waiting', message: null };
    // Its own key exits the CLI (the conversation is open elsewhere).
    case 'leave':
      await answerLaunchScreen(terminalOf(session.tmuxName), runtime, shown.kind, action.choice).catch(() => 'unsure' as const);
      return { verdict: 'failed', message: t(RESUME_CONFLICT_MESSAGE) };
    // The user's, however long that takes.
    case 'ask_user':
      return {
        verdict: 'waiting',
        message: shown.kind === 'workspace_trust' ? t(RESUME_STARTUP_PROMPT_MESSAGE) : t('session.resume.launchScreen', { screen: screenName(shown.kind) }),
      };
    case 'wait':
      return null;
  }
}

function terminalOf(tmuxName: string) {
  return { capture: () => multiplexer.readScreen(tmuxName), sendKey: (key: 'Up' | 'Down' | 'Enter' | 'Escape') => multiplexer.sendKey(tmuxName, key) };
}

// The CLI came up on something that isn't this conversation (or can't be
// shown to be): ask it to exit through its verified exit, as at an idle
// prompt — nothing has been sent to it.
async function leave(session: ManagedSession, runtime: RuntimeDriver, message: string): Promise<ResumeIdentityVerdict> {
  try { await requestRuntimeExit(session.tmuxName, runtime, 'idle'); } catch { /* the failed attempt says why */ }
  return { verdict: 'failed', message };
}
