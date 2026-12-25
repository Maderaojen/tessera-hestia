import { RUNTIME_EXIT_TIMEOUT_MS } from '../config.js';
import { leftExitQuestion } from './exit.js';
import * as registry from '../registry/index.js';
import { getRuntimeDriver } from '../runtimes/index.js';
import { recordedRuntime, startingRuntime } from '../runtimes/resolve.js';
import { refreshStartupPrompt } from './startupPrompt.js';
import { runtimeForProvider } from '../runtimes/types.js';
import * as multiplexer from '../multiplexer/index.js';
import type { ManagedSession } from '../records/types.js';
import { activeConversation } from './binding.js';
import { settleResumedIdentity } from './resumeIdentity.js';
import { forgetStartupObservation, judgeStartup } from './startup.js';
import { t } from '../i18n/index.js';
import { discardDraftLaunch } from './draftLaunch.js';
import { afterSessionEnd } from '../session-end/policy.js';

// The poller's half of every CLI transition the transition service
// (services/transitions.ts) starts: observing the pane until the claim can
// be committed or failed. A transition is confirmed here, never in the
// request that sent it, and survives API restarts
// (docs/decisions/0010-runtime-transition-convergence.md). While the request that
// claimed an attempt still owns it in this process, it is left alone.

/**
 * A /clear or conversation switch: exit the old CLI first; only an observed
 * shell permits the new launch, sent once. A durable 'launching' phase is
 * never replayed after a process restart.
 */
export async function reconcileClear(session: ManagedSession): Promise<void> {
  const attempt = session.clearPending;
  if (!attempt || registry.ownsClearAttemptLocally(session.id, attempt.attemptId)) return;
  if (!(await multiplexer.sessionExists(session.tmuxName))) {
    forgetStartupObservation(session.id);
    await registry.failPendingClear(
      session.id,
      attempt.attemptId,
      attempt.targetConversationId
        ? t('session.sync.tmuxEndedSwitch')
        : t('session.sync.tmuxEndedClear'),
      { exited: false, tmuxMissing: true },
    );
    return;
  }
  // Once launching, the CLI to recognize is the one being started: for a
  // switch the target conversation's runtime (the session is still bound
  // to the CLI that just exited until the switch commits), for a /clear
  // the runtime the attempt recorded.
  if (attempt.phase === 'launching') {
    const target = attempt.targetConversationId
      ? session.conversations?.find((conversation) => conversation.id === attempt.targetConversationId)
      : undefined;
    const launched = startingRuntime(session);
    if (!launched) return;
    const liveness = await multiplexer.sessionLiveness(session.tmuxName, launched.processIdentity);
    await judgeRelaunch(session, attempt, liveness, target ? { runtime: launched, conversation: target } : null);
    return;
  }
  // Before launching, "dead" means the CLI being left has exited — which
  // for a switch may not be the one it switches to. That is the runtime
  // still bound to the session (a CLI that already exited has none; only a
  // shell is recognized then).
  const exitingProvider = attempt.exitProvider ?? attempt.provider ?? session.provider ?? 'claude';
  const observedRuntime = recordedRuntime(session, activeConversation(session));
  if (observedRuntime && observedRuntime.provider !== exitingProvider) return;
  const liveness = await multiplexer.sessionLiveness(session.tmuxName, observedRuntime?.processIdentity ?? { commands: [], wrappers: [] });
  forgetStartupObservation(session.id);
  if (liveness !== 'dead') {
    // Never wait silently on an exit that isn't happening, and never
    // re-send it. Past the timeout a switch or a /clear hands the decision
    // to the user: force-reset the pane, or cancel. (e.g. Codex 0.157.1
    // only interrupts on C-c while it works — a background subagent the
    // app took for idle — and stays running.)
    const requestedAt = Date.parse(attempt.exitRequestedAt ?? attempt.startedAt);
    const overdue = !Number.isFinite(requestedAt) || Date.now() - requestedAt >= RUNTIME_EXIT_TIMEOUT_MS;
    // The CLI asked about background work its exit would stop instead of
    // exiting (Claude Code 2.1.309–2.1.310): left with its cancel key at
    // once, and the user decides — forcing stops that work too.
    if (attempt.phase === 'waiting_exit' && observedRuntime && await leftExitQuestion(session.tmuxName, observedRuntime)) {
      await registry.setPendingExitPhase(session.id, attempt.attemptId, 'waiting_exit', 'awaiting_force');
      await registry.updateSession(session.id, { lastError: t('session.sync.exitBackgroundWork') });
      return;
    }
    if (overdue && attempt.phase === 'waiting_exit') {
      await registry.setPendingExitPhase(session.id, attempt.attemptId, 'waiting_exit', 'awaiting_force');
    }
    return;
  }
  const launching = await registry.beginPendingClearLaunch(session.id, attempt.attemptId);
  const launchAttempt = launching?.clearPending;
  if (!launchAttempt) return;
  try {
    await multiplexer.runCommandLine(session.tmuxName, launchAttempt.launchArgv);
    await registry.notePendingClearDelivery(session.id, attempt.attemptId, 'confirmed');
  } catch (err) {
    // The send could have reached tmux before the error surfaced. Keep
    // the claim and observe only; sending it again could start a twin.
    console.error(`[polling] clear launch delivery uncertain for session ${session.id}`, err);
    await registry.notePendingClearDelivery(session.id, attempt.attemptId, 'launch_uncertain', t('session.sync.newCliResultUnconfirmed'));
  } finally {
    registry.releaseClearAttempt(session.id, attempt.attemptId);
  }
}

// The relaunch after a /clear or switch was sent: commit it once the new
// CLI is confirmed (for a switch, holding the very conversation it
// resumes), fail it once it has positively not started.
async function judgeRelaunch(
  session: ManagedSession,
  attempt: NonNullable<ManagedSession['clearPending']>,
  liveness: Awaited<ReturnType<typeof multiplexer.sessionLiveness>>,
  resumed: { runtime: NonNullable<ReturnType<typeof recordedRuntime>>; conversation: NonNullable<ManagedSession['conversations']>[number] } | null,
): Promise<void> {
  const startup = await startupOf(session, `clear:${attempt.attemptId}`, liveness, attempt.launchStartedAt);
  if (startup.verdict === 'confirmed') {
    const identity = resumed
      ? await settleResumedIdentity({ session, ...resumed, dispatchedAt: attempt.launchStartedAt })
      : { verdict: 'confirmed' as const };
    if (identity.verdict === 'confirmed') await registry.commitPendingClear(session.id, attempt.attemptId);
    else if (identity.verdict === 'failed') await registry.failPendingClear(session.id, attempt.attemptId, identity.message, { exited: true });
    else {
      if (identity.message && session.lastError !== identity.message) await registry.updateSession(session.id, { lastError: identity.message });
      // The screen it waits at is shown in the chat, with the answers the app can give.
      if (resumed) await refreshStartupPrompt(session, resumed.runtime);
    }
  } else if (startup.verdict === 'failed') {
    const why = await failedStartMessage(session, startup.why);
    await registry.failPendingClear(session.id, attempt.attemptId, `${t('session.sync.newCliFailed')}\n${why}`, { exited: true });
  } else if (startup.reason !== 'grace') {
    const message = startup.reason === 'unknown' ? t('session.sync.newCliStateUnknown')
      : startup.reason === 'slow' ? t('session.sync.newCliSlow')
        : t('session.sync.newCliUnconfirmed');
    if (session.lastError !== message) await registry.updateSession(session.id, { lastError: message });
  }
}

/**
 * judgeStartup with the launch line's end mark, read only when the pane
 * shows a shell (the one case it decides).
 */
// How many of the pane's last non-empty lines a failed start shows.
const FAILED_START_TAIL_LINES = 6;

/**
 * Why a start failed, for the user: that the CLI quit or never came up,
 * and the terminal's last lines, which usually say why (a sign-in, an
 * error, a shell still busy). The lines are also logged.
 */
async function failedStartMessage(session: Pick<ManagedSession, 'id' | 'tmuxName'>, why: 'ended' | 'timed_out'): Promise<string> {
  const lead = t(why === 'ended' ? 'session.sync.launchQuit' : 'session.sync.launchTimedOut');
  let screen = '';
  try { screen = (await multiplexer.readScreen(session.tmuxName)) ?? ''; } catch { /* the pane is gone: the lead alone */ }
  const tail = screen.split('\n').map((line) => line.trimEnd()).filter(Boolean).slice(-FAILED_START_TAIL_LINES).join('\n');
  console.warn(`[startup] session ${session.id}: CLI ${why === 'ended' ? 'quit' : 'never came up'}${tail ? `; its screen ended with:\n${tail}` : ''}`);
  return tail ? `${lead}\n${t('session.sync.terminalTail', { tail })}` : lead;
}

async function startupOf(session: Pick<ManagedSession, 'id' | 'tmuxName'>, attemptKey: string, liveness: Awaited<ReturnType<typeof multiplexer.sessionLiveness>>, dispatchedAt: string | null) {
  const ended = liveness === 'dead' ? await multiplexer.commandLineEnded(session.tmuxName) : null;
  return judgeStartup(session.id, attemptKey, liveness, dispatchedAt, ended);
}

/**
 * An explicit resume of a dead tmux's conversation, claimed before
 * 2026-12-13: none is made any more (every continue is a conversation
 * switch, reconcileClear), this finishes one left in flight; removal:
 * docs/internal/watch-list.md W58. Its command is never replayed
 * after a process restart. Resolved only from observed tmux/provider
 * liveness; unknown stays claimed so a user cannot accidentally launch a
 * duplicate CLI.
 */
export async function reconcileResume(session: ManagedSession): Promise<void> {
  const attempt = session.resumePending;
  if (!attempt) return;
  if (!(await multiplexer.sessionExists(session.tmuxName))) {
    forgetStartupObservation(session.id);
    await registry.rollbackPendingResume(session.id, attempt.attemptId, t('session.sync.tmuxNotRecovered'));
    return;
  }
  // The CLI being resumed is the claimed conversation's runtime. The claim
  // required one that resumes; without it nothing can be recognized, and
  // the attempt stays claimed rather than guessing.
  const conversation = session.conversations?.find((item) => item.id === attempt.conversationId);
  const runtime = conversation && recordedRuntime(session, conversation);
  if (!runtime) return;
  const liveness = await multiplexer.sessionLiveness(session.tmuxName, runtime.processIdentity);
  // The claim is taken just before the resume command is sent.
  const startup = await startupOf(session, `resume:${attempt.attemptId}`, liveness, attempt.startedAt);
  if (startup.verdict === 'confirmed') {
    // Only once the CLI holds this very conversation (sync/resumeIdentity.ts).
    const identity = await settleResumedIdentity({ session, runtime, conversation: conversation!, dispatchedAt: attempt.startedAt });
    if (identity.verdict === 'confirmed') await registry.commitPendingResume(session.id, attempt.attemptId);
    else if (identity.verdict === 'failed') await registry.rollbackPendingResume(session.id, attempt.attemptId, identity.message);
    else if (identity.message && session.lastError !== identity.message) await registry.updateSession(session.id, { lastError: identity.message });
  } else if (startup.verdict === 'failed') await registry.rollbackPendingResume(session.id, attempt.attemptId, t('session.sync.cliNotRecovered'));
}

/**
 * A fresh launch. Resolved only through an affirmative process check;
 * unknown remains pending and cannot create a conversation or import any
 * transcript.
 */
export async function reconcileLaunch(session: ManagedSession): Promise<void> {
  if (session.status !== 'launching' || !session.launchPending) return;
  const attemptAt = session.launchPending.providerLaunchedAt;
  // Claim before observing: cancellation must not reset the pane between a
  // positive observation and its commit, and an old poll snapshot must not
  // observe or roll back a subsequent launch.
  const claimed = await registry.claimPendingLaunch(session.id, attemptAt);
  if (!claimed) return;
  try {
    const attempt = claimed.launchPending!;
    const runtime = getRuntimeDriver(attempt.runtimeId ?? attempt.launchProfile.runtimeId ?? runtimeForProvider(attempt.provider));
    if (!runtime || runtime.provider !== attempt.provider) return;
    const liveness = await multiplexer.sessionLiveness(claimed.tmuxName, runtime.processIdentity);
    // providerLaunchedAt is stamped immediately before the command is sent.
    const startup = await startupOf(claimed, `launch:${attemptAt}`, liveness, attemptAt);
    if (startup.verdict === 'confirmed') {
      await registry.commitConversationLaunch(session.id, {
        provider: attempt.provider,
        runtimeId: attempt.runtimeId,
        providerSessionId: attempt.providerSessionId,
        providerLaunchedAt: attemptAt,
        launchProfile: attempt.launchProfile,
      }, attemptAt);
    } else if (startup.verdict === 'failed') {
      // A create-and-launch's first launch: the session never became one.
      const message = await failedStartMessage(claimed, startup.why);
      if (!(afterSessionEnd(claimed, { what: 'first_launch' }) === 'discard' && await discardDraftLaunch(session.id, { reason: 'failed', message }, 'reconcile'))) {
        await registry.rollbackPendingLaunch(session.id, message, attemptAt);
      }
    }
  } finally {
    registry.releaseLaunchAttempt(session.id, attemptAt);
  }
}
