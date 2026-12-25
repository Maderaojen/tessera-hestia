import { randomUUID } from 'node:crypto';
import { access, stat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { TMUX_SOCKET } from '../config.js';
import { getLaunchProfileCatalog } from '../launch-profiles/index.js';
import * as registry from '../registry/index.js';
import { advanceQueuedSend } from './queuedSend.js';
import { getProject } from '../project-store/index.js';
import { relocatePath } from '../contract/folderMove.js';
import * as multiplexer from '../multiplexer/index.js';
import { tmuxEnvFor } from './tmux-env.js';
import { endIfTmuxGone } from './sessions.js';
import { discardDraftLaunch } from '../sync/draftLaunch.js';
import { afterSessionEnd } from '../session-end/policy.js';
import type { ErrorCode, ErrorParams } from '../contract/errors.js';
import { activeTurnPhase, isReplying, type ConversationSegment, type LaunchProfileSnapshot, type ManagedSession, findActiveConversation } from '../records/types.js';
import { conversationForkBlocked } from '../runtimes/conversation-blocks.js';
import { continueActiveDecision, continueDecision, newConversationDecision, offered } from '../runtimes/lifecycle-offers.js';
import { getRuntimeDriverForProvider, getRuntimeDriver } from '../runtimes/index.js';
import { resumableRuntime } from '../runtimes/resume.js';
import { buildLaunchCommand, permissionModeRefusal, snapshotLaunchProfile } from '../runtimes/launch.js';
import { snapshotAccountCommand } from '../accounts/registry.js';
import type { PermissionMode } from '../contract/permissions.js';
import { permissionModes } from '../permission-modes/service.js';
import type { LaunchProfile } from '../runtimes/launch-profile.js';
import type { RuntimeDriver } from '../runtimes/types.js';
import { recordedRuntime, segmentRuntime } from '../runtimes/resolve.js';
import { applyRuntimeLeftReady } from '../sync/turnEffects.js';
import { canRequestExit, requestRuntimeExit } from '../sync/exit.js';
import { checkCommandAvailable } from '../runtimes/command-check.js';
import { withCliInput } from '../sync/sessionLock.js';
import { forgetStartupObservation } from '../sync/startup.js';
import { t, type MessageKey } from '../i18n/index.js';
import { isTerminalSession } from '../terminal/session.js';
import { cliIdleForRestart, restartGivesFullState } from '../terminal/cli-restart.js';
import { heavyRunSessionEnv } from '../host-load/tessera-queue.js';
import { projectFolders } from '../contract/projectFolders.js';

// Every user-started CLI transition — launch, /clear, continuing a
// conversation, and the force/cancel answers of a switch —
// from its preconditions through the durable claim to the one dispatch of
// its command. Confirming that the CLI actually started (or exited) is the
// poller's (sync/transitionReconciler.ts), never done here
// (docs/decisions/0010-runtime-transition-convergence.md). HTTP routes only translate
// the result; nothing here knows about requests.

/**
 * `status` is the HTTP status the routes have always answered with, and
 * `error` the message shown to the user. `session` is what to show after
 * an accepted transition (absent where the route has always sent no body).
 */
export type TransitionResult =
  // `permissionMode`: the mode a launch or a handoff starts its CLI in;
  // `permissionFallbackFrom`: the saved mode it couldn't use (this host
  // can't now), so it starts in cli_default instead.
  // 204: the session itself is gone — a create-and-launch's first launch
  // was cancelled, so the session was discarded (sync/draftLaunch.ts).
  | { ok: true; status: 200 | 202 | 204; session?: ManagedSession; permissionMode?: PermissionMode; permissionFallbackFrom?: PermissionMode }
  // `replying`: refused only because a reply is under way (`unlessReplying`): asked again once it ends.
  | { ok: false; status: 400 | 404 | 409 | 503; code: ErrorCode; error: string; params?: ErrorParams; replying?: true };

const accepted = (session: ManagedSession | undefined, status: 200 | 202 = 202): TransitionResult => ({ ok: true, status, session });
// The folder it was in is gone (moved, renamed or deleted): `cwd` says
// which, so the app can offer 指出新位置 — a relink of that folder
// (folder-move) — before trying again.
/**
 * The folder that went away with a session's: its project's folder holding
 * it when that one is gone too (the whole project was renamed), else its
 * own. Pointing that one at its new place fixes the project and every
 * session in it, not only this one.
 */
async function missingFolder(session: Pick<ManagedSession, 'cwd' | 'projectId'>): Promise<string> {
  const project = await getProject(session.projectId);
  const holding = (project ? projectFolders(project) : []).map((each) => each.path).filter((folder) => relocatePath(session.cwd, folder, folder) !== null);
  // The outermost first: a project folder inside another project folder of the same project.
  holding.sort((a, b) => a.length - b.length);
  for (const folder of holding) if (!(await directoryExists(folder))) return folder;
  return session.cwd;
}

const cwdMissing = async (session: Pick<ManagedSession, 'cwd' | 'projectId'>): Promise<TransitionResult> =>
  refused(409, 'recovery_cwd_missing', t('session.transition.cwdMissing'), { cwd: session.cwd, folder: await missingFolder(session) });
const refused = (status: 400 | 404 | 409 | 503, code: ErrorCode, error: string, params?: ErrorParams): TransitionResult => (
  { ok: false, status, code, error, ...(params ? { params } : {}) }
);

async function runnable(executable: string, cwd: string): Promise<boolean> {
  // Bare command names are resolved by the destination tmux pane's shell,
  // which is the same environment that runs provider launch commands. The
  // API may be a systemd service with a narrower PATH, so checking its PATH
  // here incorrectly rejects valid commands such as `~/.local/bin/claude`.
  if (!executable) return false;
  if (!path.isAbsolute(executable) && !executable.includes('/')) return true;
  const candidates = path.isAbsolute(executable)
    ? [executable]
    : [path.resolve(cwd, executable)];
  for (const candidate of candidates) {
    try { await access(candidate, fsConstants.X_OK); return true; } catch { /* try next PATH entry */ }
  }
  return false;
}

async function readableDirectory(value: string): Promise<boolean> {
  if (!path.isAbsolute(value)) return false;
  try {
    return (await stat(value)).isDirectory() && (await access(value, fsConstants.R_OK), true);
  } catch { return false; }
}

// Whether the session's working directory is still there to reopen its
// tmux in. A tmux can't start in a folder that was moved or deleted, and a
// CLI resumed elsewhere might not find its conversation.
async function directoryExists(value: string): Promise<boolean> {
  try {
    return (await stat(value)).isDirectory();
  } catch { return false; }
}


/**
 * Whether a recorded conversation can be reopened right now: its runtime
 * resumes in place (runtimes/resume.ts), its saved launch profile still
 * builds a runnable resume command whose home and conversation folder
 * exist, and its CLI transcript is still the conversation's own. Returns
 * that command's argv. Every continue goes through it (continueConversation).
 *
 * The provider session id is what identifies the transcript; the recorded
 * file is only where it was last seen. A lookup that finds the same id
 * (by its id-based identity) at another path — the CLI moved it, a
 * worktree took it over — is still this conversation: `movedTo` carries
 * the new path for the caller to record before claiming.
 */
async function verifyResumable(conversation: ConversationSegment, cwd: string, sessionId: string, priorCwds?: readonly string[]): Promise<{ ok: true; argv: string[]; movedTo: string | null } | { ok: false; code: ErrorCode; error: string }> {
  const profile = conversation.launchProfile;
  const runtime = resumableRuntime(conversation);
  // A source's account resumes the way its source runs it now (accounts/).
  const account = profile ? await snapshotAccountCommand(profile) : null;
  if (account && !account.ok && account.code === 'account_source_unavailable') {
    return { ok: false, code: 'account_source_unavailable', error: t('session.transition.accountSourceUnavailable') };
  }
  const accountCommand = account?.ok ? account.command : null;
  const argv = runtime && profile && account?.ok && conversation.providerSessionId
    ? buildLaunchCommand(runtime, profile, cwd, { kind: 'resume', providerSessionId: conversation.providerSessionId }, accountCommand, heavyRunSessionEnv(runtime.runtimeId, sessionId))?.argv ?? null
    : null;
  if (!runtime || !profile || !argv || !(await readableDirectory(profile.home ?? '')) || !(await readableDirectory(profile.conversationRoot ?? '')) || !(await runnable(accountCommand?.argv[0] ?? profile.delegate.executable, cwd))) {
    return { ok: false, code: 'resume_profile_unavailable', error: t('session.transition.resumeProfileUnavailable') };
  }
  const lookup = await runtime.locateSessionFile({
    cwd,
    priorCwds,
    providerSessionId: conversation.providerSessionId!,
    launchedAfter: conversation.startedAt,
    conversationRoot: profile.conversationRoot,
  });
  const missing = { ok: false as const, code: 'resume_transcript_missing' as const, error: t('session.transition.resumeTranscriptMissing') };
  if (lookup.status !== 'resolved' || !lookup.file) return missing;
  if (path.resolve(lookup.file) === path.resolve(conversation.transcript.file!)) return { ok: true, argv, movedTo: null };
  // Elsewhere: only a lookup that found it by the session id itself counts.
  if (lookup.identity !== 'pinned_id' && lookup.identity !== 'verified_metadata') return missing;
  return { ok: true, argv, movedTo: lookup.file };
}

// Records where a conversation's transcript is now (verifyResumable's
// movedTo) in one registry write: the segment's file, and for the active
// conversation the session's mirrors of it too (registry.updateConversation),
// so polling never sees a half-moved binding and re-imports nothing — turns
// are matched by their timestamps, not by file.
export async function recordMovedTranscript(session: ManagedSession, conversation: ConversationSegment, movedTo: string | null): Promise<void> {
  if (!movedTo) return;
  await registry.updateConversation(session.id, conversation.id, { transcript: { ...conversation.transcript, file: movedTo } });
}

/**
 * What reopening a conversation may ask of the rest of the app. Injected by
 * the route so the transition service stays free of continuity/ (which
 * itself drives transitions).
 */
export type ResumeDeps = {
  // When the account behind this saved launch profile is known to be over
  // its usage limit, the time it resets; null otherwise.
  accountLimitedUntil?(profile: LaunchProfileSnapshot): Promise<string | null>;
};

// A conversation is only reopened on the account it was recorded on (a
// thread lives in that account's own home). One known to be over its
// limit couldn't answer anyway: refused, with when it resets. After a
// handoff this is the usual reason the earlier conversation can't be
// switched back to yet.
async function accountLimitRefusal(conversation: ConversationSegment, deps: ResumeDeps): Promise<TransitionResult | null> {
  if (!conversation.launchProfile || !deps.accountLimitedUntil) return null;
  const until = await deps.accountLimitedUntil(conversation.launchProfile);
  return until
    ? refused(409, 'resume_account_limited', t('session.transition.resumeAccountLimited', { until }), { until })
    : null;
}

// Opens a session's tmux again (it ended; recovering or switching needs
// one), on this install's own server: an older session that was on the
// default server moves over with it, its record first so every later
// command goes to the new one (multiplexer/tmux/run.ts SocketLookup).
async function reopenTmux(session: ManagedSession): Promise<void> {
  if (session.tmuxSocket !== TMUX_SOCKET) await registry.updateSession(session.id, { tmuxSocket: TMUX_SOCKET });
  await multiplexer.openSession(session.tmuxName, session.cwd, await tmuxEnvFor(session.id));
}

// A command the pane's shell can't find would only print "command not found"
// and leave the launch waiting out the whole startup grace. Only a definite
// "missing" refuses; an unclear check launches as before.
async function refuseMissingCommand(executable: string, session: ManagedSession): Promise<TransitionResult | null> {
  if (await checkCommandAvailable(executable, { tmuxName: session.tmuxName, cwd: session.cwd }) !== 'missing') return null;
  return refused(409, 'launch_cli_not_found', t('session.transition.cliNotFound', { command: executable }), { command: executable });
}

const PERMISSION_REFUSALS = {
  permission_mode_unsupported: 'session.transition.permissionModeUnsupported',
  permission_mode_unavailable: 'session.transition.permissionModeUnavailable',
  permission_mode_conflict: 'session.transition.permissionModeConflict',
} as const satisfies Record<string, MessageKey>;

/**
 * The snapshot a launch of `profile` in this tmux starts from, with its
 * permission mode: the
 * launch's own `requested` one, else the tmux's or the global setting. A
 * native profile whose own args already decide permissions refuses a mode
 * chosen for this launch; one only inherited from a setting gives way to
 * the profile's args (cli_default) instead of blocking every launch of it.
 */
async function snapshotWithMode(
  sessionId: string, runtime: RuntimeDriver, profile: LaunchProfile, requested: PermissionMode | undefined,
): Promise<{ ok: true; snapshot: LaunchProfileSnapshot; fallbackFrom?: PermissionMode } | { ok: false; result: TransitionResult }> {
  const resolved = await permissionModes.launchMode({ sessionId, runtimeId: runtime.runtimeId, ...(requested ? { requested } : {}) });
  if (!resolved.ok) return { ok: false, result: refused(400, resolved.code, t(PERMISSION_REFUSALS[resolved.code])) };
  const fallback = resolved.fallbackFrom ? { fallbackFrom: resolved.fallbackFrom } : {};
  const snapshot = snapshotLaunchProfile(runtime, profile, resolved.mode);
  const refusal = permissionModeRefusal(runtime, snapshot);
  if (!refusal) return { ok: true, snapshot, ...fallback };
  if (requested === undefined) return { ok: true, snapshot: snapshotLaunchProfile(runtime, profile), fallbackFrom: resolved.mode };
  return { ok: false, result: refused(409, refusal, t(PERMISSION_REFUSALS[refusal])) };
}

/**
 * Starts a profile's CLI in a tmux with none bound. With `fork`, the CLI
 * forks that conversation (of session `sessionId`) instead of starting
 * fresh — a branch line's native fork (ADR 0023 決策 3): the profile must
 * run the runtime that recorded it, and the runtime must fork.
 */
/** A launch's name as kept: trimmed, as long as a tmux's own name may be (the rename route's limit); none when blank. */
export const LAUNCH_NAME_MAX = 200;
export function launchName(raw: string | undefined): string | undefined {
  const name = raw?.trim().slice(0, LAUNCH_NAME_MAX);
  return name || undefined;
}

export async function launch(
  sessionId: string,
  request: { profileId: string; name?: string; fork?: { sessionId: string; conversation: ConversationSegment }; permissionMode?: PermissionMode },
): Promise<TransitionResult> {
  const catalog = await getLaunchProfileCatalog();
  const profile = catalog.profiles.find((candidate) => candidate.id === request.profileId);
  // The conversation's name (capability conversation_name), and the CLI's own where it takes one (launch_name).
  const name = launchName(request.name);
  if (!profile) return refused(400, 'launch_profile_unavailable', 'launch profile unavailable; refresh the launch options');
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  // A terminal session stays a shell (terminal/session.ts): its kind doesn't change.
  if (isTerminalSession(session)) return refused(409, 'terminal_session_no_cli', 'a terminal session runs no CLI of the app; open a conversation session for one');
  if (session.status === 'dead' || await endIfTmuxGone(session)) return refused(409, 'session_dead', 'session is dead');
  if (session.status === 'launching' && session.launchPending) return refused(409, 'launch_unconfirmed', t('session.transition.launchUnconfirmed'));
  if (session.provider !== null) {
    return refused(409, 'cli_already_running', 'an active CLI is already bound to this tmux session; wait for it to exit before launching another');
  }

  const provider = profile.provider;
  const runtimeId = profile.runtimeId ?? getRuntimeDriverForProvider(provider).runtimeId;
  const runtime = getRuntimeDriver(runtimeId);
  if (!runtime || runtime.provider !== provider) return refused(409, 'runtime_unrecognized', t('session.transition.runtimeUnrecognized'));
  const snapshot = await snapshotWithMode(session.id, runtime, profile, request.permissionMode);
  if (!snapshot.ok) return snapshot.result;
  const launchProfile = snapshot.snapshot;
  const from = request.fork?.conversation;
  if (from && (conversationForkBlocked(from) || segmentRuntime(from)?.runtimeId !== runtimeId)) {
    return refused(409, 'launch_config_incomplete', t('session.transition.forkProfileUnusable'));
  }
  const account = await snapshotAccountCommand(launchProfile);
  if (!account.ok && account.code === 'account_source_unavailable') return refused(409, 'account_source_unavailable', t('session.transition.accountSourceUnavailable'));
  const command = account.ok ? buildLaunchCommand(runtime, launchProfile, session.cwd, from
    ? { kind: 'fork', fromProviderSessionId: from.providerSessionId! }
    : { kind: 'fresh', name }, account.command, heavyRunSessionEnv(runtime.runtimeId, session.id)) : null;
  if (!command || !account.ok) return refused(409, 'launch_config_incomplete', t('session.transition.launchConfigIncomplete'));
  const missing = await refuseMissingCommand(account.command?.argv[0] ?? launchProfile.delegate.executable, session);
  if (missing) return missing;
  const launchedAt = new Date().toISOString();

  // Preserve the existing visible launch state, but do not bind provider/profile
  // or create a conversation until pane liveness positively confirms startup.
  const pending = await registry.beginPendingLaunch(session.id, {
    provider,
    runtimeId,
    providerSessionId: command.providerSessionId,
    providerLaunchedAt: launchedAt,
    previousStatus: session.status,
    previousTurnPhase: session.turnPhase,
    launchProfile,
    ...(request.fork ? { fork: { fromSessionId: request.fork.sessionId, fromConversationId: request.fork.conversation.id } } : {}),
    ...(name ? { name } : {}),
  });
  if (!pending) return refused(409, 'cli_already_running', 'another launch or active CLI is already bound to this tmux session');
  // Claim, then dispatch exactly once. Whether the CLI actually started is
  // judged by the poller under the one startup rule every transition shares.
  try {
    await multiplexer.runCommandLine(session.tmuxName, command.argv);
  } catch {
    // The keys may have reached tmux before the error surfaced. Keep the
    // claim and let the poller observe; sending again could start a twin.
    await registry.updateSession(session.id, { lastError: t('session.transition.launchDeliveryUncertain') });
    return refused(503, 'launch_delivery_uncertain', t('session.transition.launchDeliveryUncertain'));
  } finally {
    registry.releaseLaunchAttempt(session.id, launchedAt);
  }
  // A message whose start failed (重試, 換一個) waits for this one now (services/queuedSend.ts).
  if (pending.queuedSend) await advanceQueuedSend(session.id);
  return {
    ok: true, status: 202, session: (await registry.getSession(session.id)) ?? pending, permissionMode: launchProfile.permissionMode ?? 'cli_default',
    ...(snapshot.fallbackFrom ? { permissionFallbackFrom: snapshot.fallbackFrom } : {}),
  };
}

/**
 * The user gave up on a launch still waiting for its startup to be
 * confirmed: the pane is reset to a fresh shell — ending whatever the
 * command started, so no unbound CLI is left behind — and the session goes
 * back to where it was before the launch, ready for another one.
 */
export async function cancelLaunch(sessionId: string): Promise<TransitionResult> {
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  const attempt = session.launchPending;
  // Still between claim and dispatch: the launch request itself decides.
  if (session.status !== 'launching' || !attempt || registry.ownsLaunchAttemptLocally(session.id, attempt.providerLaunchedAt)) {
    return refused(409, 'no_launch_to_cancel', t('session.transition.noLaunchToCancel'));
  }
  const claimed = await registry.claimPendingLaunch(session.id, attempt.providerLaunchedAt);
  if (!claimed) return refused(409, 'no_launch_to_cancel', t('session.transition.noLaunchToCancel'));
  try {
    // A create-and-launch's first launch: the whole session goes, its tmux
    // with it, rather than a pane reset leaving an empty tmux behind.
    if (afterSessionEnd(claimed, { what: 'first_launch' }) === 'discard' && await discardDraftLaunch(session.id, { reason: 'cancelled', message: null })) return { ok: true, status: 204 };
    try {
      await multiplexer.restartSession(claimed.tmuxName, claimed.cwd);
    } catch {
      return refused(503, 'pane_reset_failed', t('session.transition.paneResetFailed'));
    }
    forgetStartupObservation(session.id);
    const updated = await registry.rollbackPendingLaunch(session.id, null, attempt.providerLaunchedAt);
    return accepted(updated, 200);
  } finally {
    // If reset or persistence failed, the pending launch remains recoverable:
    // the poller judges the pane instead of replaying the destructive reset.
    registry.releaseLaunchAttempt(session.id, attempt.providerLaunchedAt);
  }
}

/**
 * The app's exact `/clear`: asks the running CLI to exit through its
 * runtime's verified exit, then (in the poller, once the old CLI is
 * observed gone) starts a fresh one from the same saved profile as a new
 * conversation segment. `session` is the one the message route already
 * checked has a live, bound CLI.
 */
export async function clearAndRelaunch(session: ManagedSession): Promise<TransitionResult> {
  // Offered or not by the same answer the session DTO sends (lifecycle-offers.ts).
  const decision = newConversationDecision(session);
  if (!offered(decision)) return refused(409, decision.code, decision.message, decision.params);
  return exitAndRelaunch(session, null);
}

/**
 * Hands the session over to another launch profile (continuity/): the same
 * exit-then-launch as /clear, in the same tmux, except the new conversation
 * runs `profileId`. The conversation being left stays listed. The new CLI
 * starts in `permissionMode` when the user chose one for this handoff,
 * else in the tmux's or the global setting for its runtime — never in the
 * mode the conversation being left was started in. `unlessReplying`: a
 * reply under way is not interrupted, the handoff refused (`replying`).
 */
export async function handOff(
  session: ManagedSession, profileId: string, options: { force?: boolean; expectedConversationId?: string; permissionMode?: PermissionMode; unlessReplying?: boolean } = {},
): Promise<TransitionResult> {
  const catalog = await getLaunchProfileCatalog();
  const profile = catalog.profiles.find((candidate) => candidate.id === profileId);
  if (!profile) return refused(400, 'launch_profile_unavailable', 'launch profile unavailable; refresh the launch options');
  const runtime = getRuntimeDriver(profile.runtimeId ?? getRuntimeDriverForProvider(profile.provider).runtimeId);
  if (!runtime || runtime.provider !== profile.provider) return refused(409, 'runtime_unrecognized', t('session.transition.runtimeUnrecognized'));
  const snapshot = await snapshotWithMode(session.id, runtime, profile, options.permissionMode);
  if (!snapshot.ok) return snapshot.result;
  const result = await exitAndRelaunch(session, { runtime, launchProfile: snapshot.snapshot }, options);
  return result.ok
    ? { ...result, permissionMode: snapshot.snapshot.permissionMode ?? 'cli_default', ...(snapshot.fallbackFrom ? { permissionFallbackFrom: snapshot.fallbackFrom } : {}) }
    : result;
}

/** The exit and what is launched after it: claimed and typed with nothing else typed into the CLI meanwhile. */
function exitAndRelaunch(...[session, target, options]: Parameters<typeof exitThenLaunch>): Promise<TransitionResult> {
  return withCliInput(session.id, async () => exitThenLaunch((await registry.getSession(session.id)) ?? session, target, options));
}

async function exitThenLaunch(
  session: ManagedSession,
  target: { runtime: NonNullable<ReturnType<typeof getRuntimeDriver>>; launchProfile: LaunchProfileSnapshot } | null,
  options: { force?: boolean; expectedConversationId?: string; unlessReplying?: boolean } = {},
): Promise<TransitionResult> {
  if (options.expectedConversationId !== undefined && session.activeConversationId !== options.expectedConversationId) {
    return refused(409, 'clear_state_changed', t('session.transition.handoffSourceChanged'));
  }
  const conversation = findActiveConversation(session);
  const profile = conversation?.launchProfile;
  const runtime = conversation ? recordedRuntime(session, conversation) : undefined;
  if (!conversation || !profile || profile.provider !== session.provider || !runtime || runtime.provider !== session.provider) {
    return refused(409, 'clear_profile_missing', t('session.transition.clearProfileMissing'));
  }
  if (runtime.buildExitPlan().status !== 'supported') {
    return refused(409, 'clear_exit_unverified', t('session.transition.clearExitUnverified'));
  }
  // The turn phase is read here, before the claim moves the session to launching.
  const replyPhase = activeTurnPhase(session);
  const replying: TransitionResult = { ok: false, status: 409, code: 'clear_state_changed', error: t('session.transition.clearStateChanged'), replying: true };
  if (options.unlessReplying && isReplying(replyPhase)) return replying;
  // A reply that can't be interrupted safely is waited out, unless the user
  // chose to force it: then the pane is reset instead (forcePendingExit's
  // way), ending the CLI and its reply without any key sent to it.
  const forced = !canRequestExit(runtime, replyPhase);
  if (forced && !options.force) {
    return refused(409, 'clear_interrupt_unverified', t('session.transition.clearInterruptUnverified'));
  }
  // Nothing to exit, and nowhere to launch, once the tmux itself is gone.
  if (await endIfTmuxGone(session)) return refused(409, 'session_dead', 'session is dead');
  const launched = target ?? { runtime, launchProfile: profile };
  const account = await snapshotAccountCommand(launched.launchProfile);
  if (!account.ok && account.code === 'account_source_unavailable') return refused(409, 'account_source_unavailable', t('session.transition.accountSourceUnavailable'));
  const command = account.ok ? buildLaunchCommand(launched.runtime, launched.launchProfile, session.cwd, { kind: 'fresh' }, account.command, heavyRunSessionEnv(launched.runtime.runtimeId, session.id)) : null;
  if (!command || !account.ok) return refused(409, 'clear_config_incomplete', t('session.transition.clearConfigIncomplete'));
  // A handoff starts another profile's CLI: check it is there before the
  // running one is asked to exit. /clear restarts the CLI already running.
  if (target) {
    const missing = await refuseMissingCommand(account.command?.argv[0] ?? target.launchProfile.delegate.executable, session);
    if (missing) return missing;
  }
  const attemptId = randomUUID();
  const pending = await registry.beginPendingClear(session.id, {
    attemptId,
    // Rechecked against current state by beginPendingClear after every await.
    conversationId: options.expectedConversationId ?? conversation.id,
    provider: launched.runtime.provider,
    runtimeId: launched.runtime.runtimeId,
    newProviderSessionId: command.providerSessionId,
    launchArgv: command.argv,
    startedAt: new Date().toISOString(),
    previousStatus: session.status,
    previousTurnPhase: session.turnPhase,
    phase: 'waiting_exit',
    delivery: 'exit_uncertain',
    launchStartedAt: null,
    ...(target ? { exitProvider: session.provider!, launchProfile: target.launchProfile } : {}),
  }, ...(options.unlessReplying ? [{ unlessReplying: true }] : []));
  if (!pending && options.unlessReplying) {
    const now = await registry.getSession(session.id);
    if (now && isReplying(activeTurnPhase(now))) return replying;
  }
  if (!pending) return refused(409, 'clear_state_changed', t('session.transition.clearStateChanged'));
  let delivered: Awaited<ReturnType<typeof registry.notePendingClearDelivery>>;
  try {
    // Interrupts an in-flight reply first (a Codex C-c mid-turn would only
    // interrupt it and leave the CLI running).
    if (forced) await multiplexer.restartSession(session.tmuxName, session.cwd);
    else await requestRuntimeExit(session.tmuxName, runtime, replyPhase, pending);
    delivered = await registry.notePendingClearDelivery(session.id, attemptId, 'confirmed');
  } catch {
    await registry.notePendingClearDelivery(session.id, attemptId, 'exit_uncertain', t('session.transition.clearExitDeliveryUncertain'));
    registry.releaseClearAttempt(session.id, attemptId);
    return refused(503, 'clear_exit_delivery_uncertain', t('session.transition.clearExitDeliveryUncertain'));
  }
  registry.releaseClearAttempt(session.id, attemptId);
  // The old CLI is on its way out: its turn is over.
  const confirmed = delivered ?? pending;
  const left = await applyRuntimeLeftReady(confirmed);
  return accepted(left ?? confirmed);
}

/**
 * 重新開啟 for a terminal session whose tmux ended (capability
 * session_end; one whose own shell exited went to the trash instead,
 * session-end/policy.ts): a new shell in the same folder, on the same
 * record, the way recovering a conversation opens its tmux again — but no
 * CLI is started in it, a terminal session never has one. 200 with the
 * session, now a running shell.
 */
export async function reopenTerminal(sessionId: string): Promise<TransitionResult> {
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  if (!isTerminalSession(session)) return refused(409, 'not_terminal_session', 'not a terminal session; a conversation is recovered with /recover');
  if (session.status !== 'dead' || await multiplexer.sessionPresence(session.tmuxName) !== 'gone') {
    return refused(409, 'terminal_not_ended', 'its tmux still runs');
  }
  if (!(await directoryExists(session.cwd))) return await cwdMissing(session);
  try {
    await reopenTmux(session);
  } catch {
    return refused(409, 'recovery_tmux_failed', t('session.transition.recoveryTmuxFailed'));
  }
  const reopened = await registry.reopenedTerminal(session.id);
  if (!reopened) {
    // Trashed or changed meanwhile: the shell just opened isn't wanted.
    await multiplexer.closeSession(session.tmuxName);
    return refused(409, 'recovery_state_changed', t('session.transition.recoveryStateChanged'));
  }
  return accepted(reopened, 200);
}

/**
 * 繼續這段對話: the one way a recorded conversation is continued in its
 * session's tmux, whichever button asked — the sidebar's on an ended
 * session (POST /recover, no `conversationId`: the active one), the chat's
 * on an earlier conversation (POST …/conversations/:id/resume), moving in
 * an outside tmux (external-tmux/) and restartCliForFullState. Whether it is
 * offered at all is runtimes/lifecycle-offers.ts's, the same answer the
 * session DTO sends.
 *
 * Only one CLI ever runs per tmux, whatever the record says: the pane is
 * looked at now. A tmux that is gone is opened again; a shell in the
 * session's own folder needs nothing; a running CLI whose runtime has a
 * verified exit is asked to leave that way (interrupting an in-flight reply
 * before that); anything else — an unknown process, a CLI with no verified
 * exit, a shell somewhere else — waits for the user to agree before the
 * pane is reset (forceConversationSwitch). This holds for an ended session
 * too, whose same-name tmux may still run a CLI. The resume itself is sent
 * and confirmed by polling, on the same claim as a /clear, so it is never
 * sent twice.
 */
export function continueConversation(
  sessionId: string, conversationId: string | undefined, deps: ResumeDeps = {}, options: { restart?: boolean } = {},
): Promise<TransitionResult> {
  return withCliInput(sessionId, () => continueNow(sessionId, conversationId, deps, options));
}

async function continueNow(
  sessionId: string, conversationId: string | undefined, deps: ResumeDeps, options: { restart?: boolean },
): Promise<TransitionResult> {
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  const target = conversationId === undefined
    ? findActiveConversation(session)
    : session.conversations?.find((conversation) => conversation.id === conversationId);
  if (conversationId !== undefined && !target) return refused(404, 'conversation_not_found', 'not found');
  const decision = conversationId === undefined
    ? continueActiveDecision(session)
    : continueDecision(session, target!, options);
  if (!offered(decision)) return refused(409, decision.code, decision.message, decision.params);
  if (!target) return refused(409, 'not_recoverable', 'this session has no conversation to continue');
  const resumable = await verifyResumable(target, session.cwd, session.id, session.priorCwds);
  if (!resumable.ok) return refused(409, resumable.code, resumable.error);
  const limited = await accountLimitRefusal(target, deps);
  if (limited) return limited;

  // What's in the pane right now decides how the exit starts. A shell back
  // in the session's own cwd needs no exit at all; a running CLI whose
  // runtime has a verified exit is asked to leave that way; anything else
  // (an unknown process, a shell somewhere else) goes straight to asking
  // the user. So does a CLI still running in an ended session's same-name
  // tmux: the record no longer knows whether it is replying, so no key is
  // typed into it unasked.
  const exists = await multiplexer.sessionExists(session.tmuxName);
  if (!exists && !(await directoryExists(session.cwd))) return await cwdMissing(session);
  const exitProvider = session.provider ?? 'claude';
  const leaving = session.conversations?.find((conversation) => conversation.id === session.activeConversationId && !conversation.endedAt);
  const running = session.provider ? recordedRuntime(session, leaving) : undefined;
  const replyPhase = activeTurnPhase(session);
  let phase: 'waiting_exit' | 'awaiting_force' = 'waiting_exit';
  let sendExit = false;
  if (exists) {
    const [liveness, panePath] = await Promise.all([
      // Without a known runtime only a plain shell can be recognized.
      multiplexer.sessionLiveness(session.tmuxName, running?.processIdentity ?? { commands: [], wrappers: [] }),
      multiplexer.workingDirectory(session.tmuxName),
    ]);
    if (liveness === 'alive' && running && session.status !== 'dead' && canRequestExit(running, replyPhase)) sendExit = true;
    else if (liveness !== 'dead' || !panePath || path.resolve(panePath) !== path.resolve(session.cwd)) phase = 'awaiting_force';
  }
  await recordMovedTranscript(session, target, resumable.movedTo);
  const attemptId = randomUUID();
  const now = new Date().toISOString();
  const claim = {
    attemptId,
    conversationId: leaving?.id ?? null,
    targetConversationId: target.id,
    newProviderSessionId: target.providerSessionId!,
    launchArgv: resumable.argv,
    startedAt: now,
    previousStatus: session.status,
    previousTurnPhase: session.turnPhase,
    phase,
    launchStartedAt: null,
    exitProvider,
    exitRequestedAt: now,
  };
  const pending = options.restart ? await registry.beginConversationSwitch(session.id, claim, { restart: true }) : await registry.beginConversationSwitch(session.id, claim);
  if (!pending) return refused(409, 'switch_state_changed', t('session.transition.switchStateChanged'));

  try {
    // Whatever CLI was running is on its way out: its turn is over.
    await applyRuntimeLeftReady(pending);
    if (!exists) {
      try { await reopenTmux(session); }
      catch {
        await registry.failPendingClear(session.id, attemptId, t('session.transition.tmuxRebuildFailed'), { exited: false, tmuxMissing: true });
        return refused(409, 'switch_tmux_failed', t('session.transition.tmuxRebuildFailed'));
      }
    }
    if (sendExit && running) {
      try {
        // Interrupts an in-flight reply first with the runtime's verified key.
        await requestRuntimeExit(session.tmuxName, running, replyPhase, session);
      } catch {
        await registry.failPendingClear(session.id, attemptId, t('session.transition.switchExitDeliveryUncertain'), { exited: false });
        return refused(503, 'switch_exit_delivery_uncertain', t('session.transition.switchExitDeliveryUncertain'));
      }
    }
    return accepted((await registry.getSession(session.id)) ?? pending);
  } finally {
    registry.releaseClearAttempt(session.id, attemptId);
  }
}

/**
 * Restart a CLI the user started in a terminal session (it became this
 * conversation, ADR 0080) the way Hestia continues a conversation, so it
 * runs with Hestia's hook and its full agent state is told
 * (terminal/cli-restart.ts; capability terminal_cli_restart). The running
 * CLI is asked to exit with its verified exit, then the same conversation
 * is resumed in the same tmux — a switch to the conversation already
 * running. Only while that is still what runs, and between turns: one
 * replying or waiting on a prompt is left alone (409 cli_busy).
 */
export async function restartCliForFullState(sessionId: string, deps: ResumeDeps = {}): Promise<TransitionResult> {
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  if (!restartGivesFullState(session) || !session.activeConversationId) return refused(409, 'restart_not_offered', t('session.transition.restartNotOffered'));
  if (!cliIdleForRestart(session)) return refused(409, 'cli_busy', t('session.transition.restartCliBusy'));
  return continueConversation(sessionId, session.activeConversationId, deps, { restart: true });
}

// A switch and a /clear share one pending record; a switch has a target.
type PendingExitKind = 'switch' | 'clear';
const isKind = (attempt: ManagedSession['clearPending'], kind: PendingExitKind) =>
  !!attempt && (kind === 'switch') === !!attempt.targetConversationId;
const PENDING_EXIT_REFUSALS = {
  switch: {
    notAwaiting: { code: 'no_switch_awaiting_force', message: 'session.transition.noSwitchAwaitingForce' },
    changed: { code: 'switch_changed', message: 'session.transition.switchChanged' },
    nothingToCancel: { code: 'no_switch_to_cancel', message: 'session.transition.noSwitchToCancel' },
  },
  clear: {
    notAwaiting: { code: 'no_clear_awaiting_force', message: 'session.transition.noClearAwaitingForce' },
    changed: { code: 'clear_changed', message: 'session.transition.clearChanged' },
    nothingToCancel: { code: 'no_clear_to_cancel', message: 'session.transition.noClearToCancel' },
  },
} as const;

// The user agreed to force-close a CLI that wouldn't exit: reset the pane
// to a fresh shell (the tmux itself and every transcript stay), then let
// polling launch the resume or the new conversation exactly as after a
// normal exit.
async function forcePendingExit(sessionId: string, kind: PendingExitKind): Promise<TransitionResult> {
  const refusals = PENDING_EXIT_REFUSALS[kind];
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  const attempt = session.clearPending;
  if (!attempt || !isKind(attempt, kind) || attempt.phase !== 'awaiting_force') return refused(409, refusals.notAwaiting.code, t(refusals.notAwaiting.message));
  try {
    await multiplexer.restartSession(session.tmuxName, session.cwd);
  } catch {
    return refused(503, 'pane_reset_failed', t('session.transition.paneResetFailed'));
  }
  const updated = await registry.setPendingExitPhase(session.id, attempt.attemptId, 'awaiting_force', 'waiting_exit');
  if (!updated) return refused(409, refusals.changed.code, t(refusals.changed.message));
  return accepted(updated, 200);
}

// Declined the force prompt: drop the switch or the /clear and leave the
// running CLI as it is. Only before the new command has been sent.
async function cancelPendingExit(sessionId: string, kind: PendingExitKind): Promise<TransitionResult> {
  const session = await registry.getSession(sessionId);
  if (!session) return refused(404, 'not_found', 'not found');
  const attempt = session.clearPending;
  if (!attempt || !isKind(attempt, kind) || attempt.phase === 'launching') return refused(409, PENDING_EXIT_REFUSALS[kind].nothingToCancel.code, t(PENDING_EXIT_REFUSALS[kind].nothingToCancel.message));
  return accepted(await registry.failPendingClear(session.id, attempt.attemptId, null, { exited: false }), 200);
}

export const forceConversationSwitch = (sessionId: string) => forcePendingExit(sessionId, 'switch');
export const cancelConversationSwitch = (sessionId: string) => cancelPendingExit(sessionId, 'switch');
export const forceClear = (sessionId: string) => forcePendingExit(sessionId, 'clear');
export const cancelClear = (sessionId: string) => cancelPendingExit(sessionId, 'clear');
