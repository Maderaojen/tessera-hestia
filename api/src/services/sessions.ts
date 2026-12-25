import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as projectStore from '../project-store/index.js';
import * as registry from '../registry/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import { beginClosing, endClosing } from '../sync/closing.js';
import { canRequestExit, leftExitQuestion, requestRuntimeExit } from '../sync/exit.js';
import { applyRuntimeLeftReady } from '../sync/turnEffects.js';
import * as multiplexer from '../multiplexer/index.js';
import { recordSessionEvent } from '../records/session-events.js';
import { activeTurnPhase, type ManagedSession, findActiveConversation } from '../records/types.js';
import { discardDraftLaunch } from '../sync/draftLaunch.js';
import { afterSessionEnd } from '../session-end/policy.js';
import type { SessionEndedBy } from '../contract/sessions.js';
import { t } from '../i18n/index.js';
import type { SessionKind } from '../contract/terminal.js';
import { closeDecision } from '../runtimes/lifecycle-offers.js';
import { isTerminalSession } from '../terminal/session.js';

// A managed session's life outside the registry: its tmux. The registry only records; this is where a
// session is opened, closed, deleted and checked against tmux.

/**
 * Opens a tmux in `cwd`, then records it as a managed session of the
 * project. `id`: one chosen beforehand (a delegation saves it before the
 * session exists, to find it again after a restart); `env`: variables set
 * on the tmux session (multiplexer/tmux/sessions.ts newSession); `forkOrigin`: a branch line's,
 * where it was forked from; `delegationOrigin`: a delegate's, the delegation
 * it works on; `draftLaunch`: a create-and-launch's (sync/draftLaunch.ts),
 * discarded should its first launch not start; `kind`
 * 'terminal': 只開終端機's, a shell with no CLI (terminal/session.ts).
 * `projectId` the inbox: a session in no project (capability
 * session_inbox).
 */
export async function createSession(
  cwd: string, projectId: string, options: {
    id?: string; env?: Record<string, string>;
    forkOrigin?: ManagedSession['forkOrigin']; delegationOrigin?: ManagedSession['delegationOrigin'];
    draftLaunch?: { createdProject: boolean };
    kind?: SessionKind;
  } = {},
): Promise<ManagedSession> {
  const id = options.id ?? randomUUID();
  const inInbox = projectId === projectStore.INBOX_PROJECT_ID;
  const sessionNumber = inInbox ? await nextInboxNumber() : await projectStore.reserveSessionNumber(projectId);
  if (sessionNumber === undefined) throw new Error('project not found');
  // The tmux first: a failure leaves no record of a session that never ran.
  await multiplexer.openSession(registry.tmuxNameFor(id), cwd, options.env);
  const created = await registry.createSession(cwd, projectId, sessionNumber, id);
  const origins: Partial<ManagedSession> = {
    ...(options.forkOrigin ? { forkOrigin: { ...options.forkOrigin } } : {}),
    ...(options.delegationOrigin ? { delegationOrigin: { ...options.delegationOrigin } } : {}),
    ...(options.draftLaunch ? { draftLaunch: { createdProject: options.draftLaunch.createdProject } } : {}),
    ...(options.kind === 'terminal' ? { sessionKind: 'terminal' as const } : {}),
  };
  // The project doesn't learn the folder: a session may start outside its
  // root and related folders, which stay as the user set them
  // (docs/plans/project-roots.md rule 5).
  return Object.keys(origins).length ? (await registry.updateSession(id, origins)) ?? created : created;
}

// A session in no project (the inbox, capability session_inbox): the inbox
// has no stored counter, so its number is the one after the highest its
// live sessions use, cycling from 100 to 1 as a project's does.
async function nextInboxNumber(): Promise<number> {
  const used = (await registry.listSessions())
    .filter((session) => session.projectId === projectStore.INBOX_PROJECT_ID)
    .map((session) => session.sessionNumber ?? 0);
  const last = used.length ? Math.max(...used) : 0;
  return last >= 1 && last < 100 ? last + 1 : 1;
}

/**
 * The app's delete: ends the session's tmux (whatever runs in it), lets
 * the reconcile end the turn its CLI was in like any tmux that died, then
 * moves the record to its project's trash (registry.trashSession), from
 * where it can be restored. An unknown or already-trashed id is a no-op
 * (false).
 */
export async function removeSession(id: string): Promise<boolean> {
  const session = await registry.getSession(id);
  if (!session) return false;
  // A create-and-launch's session still waiting on its first CLI: deleted
  // as if never made, not kept in the trash (session-end/policy.ts).
  if (afterSessionEnd(session, { what: 'delete' }) === 'discard' && await discardDraftLaunch(id, { reason: 'cancelled', message: null })) return true;
  await multiplexer.closeSession(session.tmuxName);
  await reconcileWithTmux({ endedByApp: id });
  await registry.trashSession(id);
  return true;
}

// How long a CLI gets to exit on its own before the close gives up and asks
// whether to force it. Claude Code runs its SessionEnd hooks on the way
// out (up to their own timeouts, 10s for the diary hook here).
const CLOSE_EXIT_TIMEOUT_MS = 20_000;
const CLOSE_EXIT_POLL_MS = 500;

export type CloseResult =
  | { status: 'closed'; session: ManagedSession }
  | { status: 'not_found' }
  // Another launch, restart or switch is in progress, or another close.
  | { status: 'in_transition' }
  // The CLI is replying and has no verified way to be interrupted first.
  | { status: 'cli_busy' }
  // Asked to exit, it didn't within CLOSE_EXIT_TIMEOUT_MS.
  | { status: 'exit_unverified' }
  | { status: 'background_work' };

/**
 * The app's "關閉此 tmux": asks the CLI running in it to exit through its
 * runtime's verified exit (interrupting a reply first where that's
 * verified), so it can finish on its own terms — hooks, last writes — then
 * ends the tmux. `force` skips the exit and ends the tmux as it is.
 * Unlike removeSession the record stays live, as a tmux that died leaves it:
 * listed as ended, its conversations kept, and resumable where the runtime
 * can resume.
 */
export async function closeSession(id: string, options: { force?: boolean } = {}): Promise<CloseResult> {
  const session = await registry.getSession(id);
  if (!session) return { status: 'not_found' };
  // Refused by the rule the DTO's `offers.close` is (runtimes/lifecycle-offers.ts).
  // Not `hidden`, an ended tmux: a closed branch line's or delegate's is still tidied up here.
  if (closeDecision(session).state === 'blocked') return { status: 'in_transition' };
  if (!beginClosing(id)) return { status: 'in_transition' };
  try {
    if (!options.force && session.status !== 'dead') {
      const exited = await exitRunningCli(session);
      if (exited !== 'exited') return { status: exited };
    }
    await multiplexer.closeSession(session.tmuxName);
    await reconcileWithTmux({ endedByApp: id });
    const closed = await registry.getSession(id);
    return closed ? { status: 'closed', session: closed } : { status: 'not_found' };
  } finally {
    endClosing(id);
  }
}

async function exitRunningCli(session: ManagedSession): Promise<'exited' | 'cli_busy' | 'exit_unverified' | 'background_work'> {
  const conversation = findActiveConversation(session);
  const runtime = session.provider ? recordedRuntime(session, conversation) : undefined;
  // No CLI of ours in it (never launched, already gone, or its whole tmux
  // gone): nothing to ask.
  if (!runtime || await cliGone(session, runtime)) return 'exited';
  // Still at its start-up prompt, no conversation has begun, and an exit's
  // Enter would answer the prompt (Codex's starts on "Trust"): nothing to
  // finish, so the tmux just ends.
  if (session.startupPrompt) return 'exited';
  const phase = activeTurnPhase(session);
  if (!canRequestExit(runtime, phase)) return 'cli_busy';
  try {
    await requestRuntimeExit(session.tmuxName, runtime, phase, session);
  } catch {
    return 'exit_unverified';
  }
  for (let waited = 0; waited < CLOSE_EXIT_TIMEOUT_MS; waited += CLOSE_EXIT_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, CLOSE_EXIT_POLL_MS));
    if (await cliGone(session, runtime)) return 'exited';
    // Asked about background work instead of exiting: never left on that
    // question; the user decides whether to close by force.
    if (await leftExitQuestion(session.tmuxName, runtime)) return 'background_work';
  }
  return 'exit_unverified';
}

/**
 * Whether the CLI in this tmux is gone: its pane is back at a shell, or the
 * tmux itself no longer exists (killed outside the app, its server gone).
 * A pane that can't be read counts as gone only once tmux confirms the
 * session is missing; any other doubt keeps the CLI counted as running.
 */
async function cliGone(session: ManagedSession, runtime: NonNullable<ReturnType<typeof recordedRuntime>>): Promise<boolean> {
  const liveness = await multiplexer.sessionLiveness(session.tmuxName, runtime.processIdentity);
  if (liveness !== 'unknown') return liveness === 'dead';
  return await multiplexer.sessionPresence(session.tmuxName) === 'gone';
}

/**
 * The check before anything is sent to a session's tmux: when tmux confirms
 * it no longer exists, the session is reconciled (marked dead, its turn
 * ended) and true is returned, so the caller refuses instead of typing
 * into nothing.
 */
export async function endIfTmuxGone(session: ManagedSession): Promise<boolean> {
  if (await multiplexer.sessionPresence(session.tmuxName) !== 'gone') return false;
  await reconcileWithTmux();
  return true;
}

/**
 * Cross-checks the registry against what tmux actually has running: a
 * session whose tmux is gone is marked dead, with why (`endedBy`), and the
 * turn its CLI was in ends with it; then what follows its end is carried
 * out (session-end/policy.ts: a draft's discarded, a terminal session's
 * own exit trashed, anything else kept). Returns those sessions. Each one
 * is logged as found gone (records/session-events.ts), except `endedByApp`: the
 * app just ended that tmux itself and logs it as its own close or delete.
 *
 * A list only names candidates: each session it misses is asked of tmux
 * itself (has-session on its own server, never a poll pass's shared list)
 * and ends only when tmux says it is gone (2026-12-13: sessions alive for
 * days, their CLI running, were ended when one list missed them). One that
 * is still there is logged (reconcile_list_missed) with the list that
 * missed it; one tmux can't answer for is left as it is.
 */
export async function reconcileWithTmux(options: { endedByApp?: string } = {}): Promise<ManagedSession[]> {
  const live = await registry.listSessions();
  const recorded = new Set(live.map((session) => session.tmuxName));
  let listed: string[];
  try {
    listed = await multiplexer.listSessionNames(recorded);
  } catch (err) {
    // tmux couldn't say what is running; that is no reason to end anything.
    console.error('[sessions] tmux session list failed; nothing reconciled', err);
    return [];
  }
  const running = new Set(listed);
  const missed = live.filter((session) => session.status !== 'dead' && !running.has(session.tmuxName));
  const gone: ManagedSession[] = [];
  for (const session of missed) {
    const presence = await multiplexer.sessionPresence(session.tmuxName, { fresh: true });
    if (presence === 'gone') gone.push(session);
    else if (presence === 'present') {
      console.warn(`[sessions] reconcile_list_missed ${session.tmuxName} (session ${session.id}): tmux has it; the list named ${JSON.stringify(listed)}`);
    }
  }
  // Whether each server a session went from is still up — the session
  // alone ended, or the whole server went (a reboot, a kill-server) — asked
  // only when something is gone, once a server.
  const serversUp = new Map<string | null, boolean | null>();
  for (const socket of new Set(gone.map((session) => session.tmuxSocket ?? null))) serversUp.set(socket, await serverUp(socket));
  const endedBy = (session: ManagedSession): SessionEndedBy | null => {
    if (session.id === options.endedByApp) return 'app';
    const up = serversUp.get(session.tmuxSocket ?? null);
    return up === true ? 'exit' : up === false ? 'lost' : null;
  };
  const died = await registry.markTmuxGone(new Set(gone.map((session) => session.tmuxName)), endedBy);
  for (const session of died) await applyRuntimeLeftReady(session);
  for (const session of died) await followEnd(session);
  for (const session of died.filter((session) => session.id !== options.endedByApp)) {
    await recordSessionEvent({
      sessionId: session.id, action: 'tmux_gone', result: 'dead', source: 'reconcile',
      detail: { tmuxName: session.tmuxName, serverRunning: serversUp.get(session.tmuxSocket ?? null) ?? null, endedBy: session.endedBy ?? null },
    });
  }
  for (const session of live) {
    if (session.status === 'dead' && running.has(session.tmuxName)) await reviveIfRunning(session);
  }
  return died;
}

/**
 * A session marked dead whose tmux the list names again: running again
 * (registry.reviveFound) when that is certain — found gone, not ended by
 * the app; its recorded runtime's CLI alive in the pane (unknown is not
 * enough) and the pane in the session's own folder, so it is that session's
 * CLI and not another one opened under the name. Logged as tmux_found.
 */
async function reviveIfRunning(session: ManagedSession): Promise<void> {
  if (session.endedBy !== 'exit' && session.endedBy !== 'lost') return;
  if (session.deletedAt || session.spawnClosedAt || isTerminalSession(session) || !session.provider) return;
  const runtime = recordedRuntime(session, findActiveConversation(session));
  if (!runtime) return;
  if (await multiplexer.sessionLiveness(session.tmuxName, runtime.processIdentity) !== 'alive') return;
  const folder = await multiplexer.workingDirectory(session.tmuxName);
  if (!folder || !(await sameFolder(folder, session.cwd))) return;
  const revived = await registry.reviveFound(session.id);
  if (!revived) return;
  await recordSessionEvent({
    sessionId: session.id, action: 'tmux_found', result: 'ready', source: 'reconcile',
    detail: { tmuxName: session.tmuxName, endedBy: session.endedBy ?? null },
  });
}

// The same folder, through links (/tmp is /private/tmp on macOS).
async function sameFolder(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const real = (folder: string) => realpath(folder).catch(() => folder);
  return (await real(a)) === (await real(b));
}

// Whether a server is up; a check that fails says nothing (null): the
// sessions found gone are still marked, only without a reason.
async function serverUp(socket: string | null): Promise<boolean | null> {
  try {
    return await multiplexer.serverRunning(socket);
  } catch (err) {
    console.error('[sessions] could not tell whether the tmux server runs', err);
    return null;
  }
}

// What follows a tmux found gone, as session-end/policy.ts decides: a
// create-and-launch's session whose tmux went before its CLI was
// confirmed never became one (discarded, sync/draftLaunch.ts); a terminal
// session whose own shell exited goes to the trash, as a delete would.
async function followEnd(session: ManagedSession): Promise<void> {
  const after = afterSessionEnd(session, { what: 'tmux', endedBy: session.endedBy ?? null });
  if (after === 'discard') {
    await discardDraftLaunch(session.id, { reason: 'failed', message: t('session.sync.tmuxEndedLaunch') }, 'reconcile');
  } else if (after === 'trash' && await registry.trashSession(session.id)) {
    await recordSessionEvent({ sessionId: session.id, action: 'trash', result: 'ok', source: 'reconcile', detail: { endedBy: session.endedBy ?? null } });
  }
}
