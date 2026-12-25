import { POLL_INTERVAL_MS } from '../config.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import * as registry from '../registry/index.js';
import { activeTurnPhase, type ManagedSession } from '../records/types.js';
import { activeConversation, resolvedBinding } from '../sync/binding.js';
import { withSessionLock } from '../sync/sessionLock.js';
import { trackerFor } from '../sync/tracker.js';
import { applyTurnEffects } from '../sync/turnEffects.js';
import { nextTurn, turnStateOf } from '../sync/turnMachine.js';
import { reconcileClear, reconcileLaunch, reconcileResume } from '../sync/transitionReconciler.js';
import { endReplyDraft } from '../sync/replyDraft.js';
import { refreshStartupPrompt, startupPromptPossible } from '../sync/startupPrompt.js';
import { advanceQueuedSend } from '../services/queuedSend.js';
import { refreshWorkspace } from '../sync/workspace.js';
import { refreshBackgroundAgents } from '../sync/backgroundAgents.js';
import { refreshActualPermissionMode } from '../sync/permissionMode.js';
import { refreshCliModel } from '../sync/cliModel.js';
import { refreshCliSuggestion } from '../sync/cliSuggestion.js';
import { turnTerminalCliIntoConversation } from '../terminal/cli-conversation.js';
import { refreshTerminalCommand } from '../terminal/command.js';
import { refreshTerminalSecret } from '../terminal/secret.js';
import { isTerminalSession } from '../terminal/session.js';
import { pollPace, reportPollTick } from '../host-load/report.js';
import { idleDelayMs, notePass, onPollerWake } from '../host-load/poll-cadence.js';
import { withPassSnapshot } from '../host-load/pass-snapshot.js';
import { reconcileWithTmux } from '../services/sessions.js';
import { stopTranscriptWatches, syncTranscriptWatches } from '../sync/transcriptWatch.js';
import { refreshAgentHook } from '../agent-state/index.js';
import { pollIdle } from './idle-turn.js';
import { checkProviderStillAlive } from './liveness.js';
import { passActivity, type PassActivity } from './pass-activity.js';
import { importWrittenTurns, pollOne } from './replying-turn.js';
import { observeRuntimeIdentity } from './runtime-identity.js';
import { settleOutgoingSends } from './settle-sends.js';

// The poller: when a pass runs, and what it does for every session, in which
// order. Each step's own work is in the file it names.

export type PollingHandle = { stop(): void };

// Each tick is scheduled only once the previous one has settled, with
// POLL_INTERVAL_MS between them, times the pace host-load/report.ts holds
// (slower while the backend is over its budget). A tick that runs long (many
// sessions, slow tmux/ps execs) must never overlap the next: both would advance the
// same trackers and apply the same turn effects twice. `runTick` is only
// swapped out by tests.
//
// Between passes that found nothing going (passActivity) the wait grows
// (host-load/poll-cadence.ts, the idle backoff); a wake (input, a screen
// opening a session) cuts a longer wait short to what the pace alone asks,
// counted from when the last pass ended.
export function startPolling(runTick: () => Promise<void> = tick): PollingHandle {
  let stopped = false;
  // The server's poller also watches the transcripts of replies being
  // written (sync/transcriptWatch.ts); a bare tick() (tests, one-off
  // passes) doesn't.
  watchingTranscripts = true;
  let timer: NodeJS.Timeout | null = null;
  let dueAt = 0;
  let lastEndedAt = Date.now();
  const paced = (): number => POLL_INTERVAL_MS * pollPace();
  const arm = (delay: number): void => {
    dueAt = Date.now() + delay;
    timer = setTimeout(() => {
      timer = null;
      runTick()
        .catch((err: unknown) => console.error('[polling] tick failed', err))
        .finally(() => {
          lastEndedAt = Date.now();
          if (!stopped) arm(Math.max(paced(), idleDelayMs()));
        });
    }, delay);
  };
  const unsubscribe = onPollerWake(() => {
    // Only a wait still pending; a pass running schedules the next itself.
    if (stopped || !timer) return;
    const soonest = lastEndedAt + paced();
    if (dueAt <= soonest) return;
    clearTimeout(timer);
    arm(Math.max(0, soonest - Date.now()));
  });
  arm(paced());
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
      watchingTranscripts = false;
      stopTranscriptWatches();
    },
  };
}

let watchingTranscripts = false;

// Runs one step for every session in turn. A step failing for one session
// is logged and never stops the others.
async function forEachSession(
  sessions: readonly ManagedSession[],
  what: string,
  step: (session: ManagedSession) => Promise<void>,
): Promise<void> {
  for (const session of sessions) {
    try {
      await step(session);
    } catch (err) {
      console.error(`[polling] ${what} for session ${session.id} failed`, err);
    }
  }
}

// One per-session step of a tick: what it is (for the log), which
// sessions it is for, and what it does. A step failing for one session is
// logged and never stops the others (forEachSession).
type SessionStep = {
  name: string;
  appliesTo?: (session: ManagedSession) => boolean;
  run: (session: ManagedSession) => Promise<void>;
};

// What each tick does for every session before the turns are read, in this
// order. A new observation of the running CLI is one more entry here.
const BEFORE_TURNS: readonly SessionStep[] = [
  // CLI transitions the app started — a /clear or switch, a resume, a
  // launch — are confirmed or failed first (sync/transitionReconciler.ts).
  { name: 'pending clear check', run: reconcileClear },
  { name: 'pending Claude resume check', run: reconcileResume },
  { name: 'pending launch check', run: reconcileLaunch },
  // Independent of (and runs for a broader set of sessions than) the
  // replying/awaiting_approval step below — a launched CLI can exit while
  // just sitting idle at 'ready' (crash, or the user typing `exit`/Ctrl+D
  // themselves), a state that step never even looks at. See
  // checkProviderStillAlive's own comment.
  {
    name: 'liveness check',
    appliesTo: (session) => !(
      session.provider === null
      || session.status === 'dead'
      || !!session.clearPending
      // A launch with a durable pending snapshot is handled above and is
      // deliberately excluded here: right after sending its command, the
      // pane can briefly still show the shell before exec lands. A launching
      // record already attached to a conversation is also a known in-flight
      // runtime transition. Pre-feature records have no active ID and must
      // still be checked/recovered even though migration backfills pending=null.
      || (session.status === 'launching' && (!!session.launchPending || !!session.activeConversationId))
    ),
    run: (session) => checkProviderStillAlive(session.id),
  },
  // A CLI without a launch-time ID may expose a process-owned identity after
  // startup. This observation is read-only and binds only the still-active
  // segment; missing or conflicting evidence leaves transcript import closed.
  {
    name: 'runtime identity observation',
    appliesTo: (session) => session.providerSessionId === null && !session.clearPending && session.status !== 'dead',
    run: (session) => observeRuntimeIdentity(session.id),
  },
  // A CLI can open with a blocking prompt (e.g. Agy's workspace trust) that
  // would eat whatever is typed. Surface it so the user can answer it, and
  // clear it once it is gone. Only read while one is possible (sync/startupPrompt.ts).
  {
    name: 'start-up prompt check',
    run: async (session) => {
      const conversation = activeConversation(session);
      const runtime = conversation ? recordedRuntime(session, conversation) : undefined;
      if (!runtime || !startupPromptPossible(session, conversation, runtime)) return;
      await refreshStartupPrompt(session, runtime);
    },
  },
  // A message the host holds until its CLI can take it (services/queuedSend.ts;
  // docs/specs/message-life.md): typed once the CLI is at its input box,
  // after any launch screen above was answered — no app on screen needed.
  { name: 'queued send', appliesTo: (session) => !!session.queuedSend, run: (session) => advanceQueuedSend(session.id) },
  // Every app send is tracked until the transcript shows it; one that never
  // shows up (a dialog ate it, the CLI wasn't listening) is surfaced with
  // its text kept, instead of vanishing when the next send replaces it.
  {
    name: 'delivery check',
    appliesTo: (session) => !!activeConversation(session)?.unconfirmedSends?.length,
    run: (session) => settleOutgoingSends(session.id),
  },
  // The checkout and branch the CLI works in, for the chat header
  // (sync/workspace.ts; throttled there).
  { name: 'workspace check', run: refreshWorkspace },
  // The CLI's own background subagents still running, for the terminal
  // button once the turn is over; cheap per tick, confirmations throttled
  // (sync/backgroundAgents.ts). Never touches the turn itself.
  { name: 'background subagent check', run: refreshBackgroundAgents },
  // The permission mode the CLI is actually in, which the terminal can
  // change (sync/permissionMode.ts); the cached transcript, once a tick.
  { name: 'permission mode check', run: refreshActualPermissionMode },
  // The model the CLI answers with, for the list's CLI label
  // (sync/cliModel.ts); the same cached transcript.
  { name: 'model check', run: refreshCliModel },
  // A terminal session's foreground program, for the lists and the header
  // (terminal/command.ts): from the pass's one list-panes.
  { name: 'terminal command check', appliesTo: isTerminalSession, run: refreshTerminalCommand },
  // Whether its pane asks for a password, for the composer's mask
  // (terminal/secret.ts): the pane's tty, only while someone watches it.
  { name: 'terminal secret check', appliesTo: isTerminalSession, run: refreshTerminalSecret },
  // A CLI started in a terminal session that has begun a conversation
  // makes it one (terminal/cli-conversation.ts, ADR 0080): only while its
  // foreground is a CLI; the next pass treats it as a conversation.
  { name: 'terminal CLI conversation check', appliesTo: (session) => isTerminalSession(session) && session.status !== 'dead', run: turnTerminalCliIntoConversation },
];

// What each tick does once the turns are read: it sees this tick's turn phase.
const AFTER_TURNS: readonly SessionStep[] = [
  // What the CLI's hook last said of its turns, for the agent state
  // (agent-state/; the hook's files are read from where they stopped).
  {
    name: 'agent hook check',
    run: async (session) => {
      const fresh = await registry.getSession(session.id);
      if (fresh) await refreshAgentHook(fresh);
    },
  },
  // The CLI's own suggested next message, for the chat to offer (display
  // only; sync/cliSuggestion.ts).
  {
    name: 'CLI suggestion check',
    run: async (session) => {
      const fresh = await registry.getSession(session.id);
      if (fresh) await refreshCliSuggestion(fresh);
    },
  },
];

async function runSteps(sessions: readonly ManagedSession[], steps: readonly SessionStep[]): Promise<void> {
  for (const step of steps) {
    await forEachSession(sessions, step.name, async (session) => {
      if (step.appliesTo && !step.appliesTo(session)) return;
      await step.run(session);
    });
  }
}

export async function tick(): Promise<void> {
  const started = performance.now();
  let sessions: ManagedSession[] = [];
  let activity: PassActivity | undefined;
  try {
    // The host is read once for the whole pass (host-load/pass-snapshot.ts),
    // whether the pass found anything going too (the idle backoff).
    sessions = await withPassSnapshot(async () => {
      const looked = await tickSessions();
      const found = await passActivity().catch(() => null);
      activity = found ?? undefined;
      notePass(found?.quiet ?? false);
      return looked;
    });
  } finally {
    // How long the pass took and what it found, for the host's own measurements (host-load/report.ts).
    const found = activity ? { busy: activity.busy, viewed: activity.viewed, terminalViews: activity.terminalViews } : {};
    reportPollTick({ ms: performance.now() - started, sessions: sessions.length, ...found });
  }
}

async function tickSessions(): Promise<ManagedSession[]> {
  // A tmux can vanish without the app knowing (killed outside it, its
  // server gone, a reboot). Checked every tick, not only when a client
  // lists sessions, so a chat left open sees its session end.
  await reconcileWithTmux().catch((err: unknown) => console.error('[polling] tmux reconcile failed', err));
  const sessions = await registry.listSessions();

  await runSteps(sessions, BEFORE_TURNS);
  for (const session of sessions) {
    const phase = activeTurnPhase(session);
    if (phase !== 'replying') {
      // paneActivity is only sampled while replying; whatever it last saw
      // belongs to a turn that is over now (imported, stopped, blocked on a
      // prompt, CLI gone). Clear it here rather than at every place that can
      // move a session out of replying (routes, registry, polling), so a
      // stale 'busy' can't linger. Only writes when there is something to
      // clear.
      trackerFor(session.id).paneIdleSince = undefined;
      trackerFor(session.id).localCommandReadySince = undefined;
      // Likewise the reply it was writing (sync/replyDraft.ts).
      endReplyDraft(session.id);
      const { effects } = nextTurn(turnStateOf(session), { type: 'pane_unsampled' });
      await applyTurnEffects(session, null, effects).catch((err: unknown) => {
        console.error(`[polling] pane activity reset for session ${session.id} failed`, err);
      });
    }
    // awaiting_approval has to keep being polled, not just replying —
    // sending a key (see routes/messages.ts /respond) no longer assumes
    // that resolves anything; only re-checking findPendingInteraction can
    // tell whether it actually did. Without this, a session would get
    // stuck showing the same interaction card forever after the first
    // keypress, since nothing else would ever look at it again.
    if (session.clearPending) continue;
    try {
      if (phase === 'replying' || phase === 'awaiting_approval') await withSessionLock(session.id, () => pollOne(session.id));
      else if (phase === 'idle') await withSessionLock(session.id, () => pollIdle(session.id));
    } catch (err) {
      console.error(`[polling] session ${session.id} failed`, err);
    }
  }

  await runSteps(sessions, AFTER_TURNS);
  if (watchingTranscripts) await watchReplyingTranscripts();
  return sessions;
}

// The transcripts of the replies being written right now, read as soon as
// they change (sync/transcriptWatch.ts).
async function watchReplyingTranscripts(): Promise<void> {
  const wanted = new Map<string, string>();
  for (const session of await registry.listSessions()) {
    if (activeTurnPhase(session) !== 'replying' || session.clearPending) continue;
    const binding = resolvedBinding(session);
    if (binding) wanted.set(session.id, binding.file);
  }
  syncTranscriptWatches(wanted, (sessionId) => {
    importWrittenTurns(sessionId).catch((err: unknown) => console.error(`[polling] reading the changed transcript of session ${sessionId} failed`, err));
  });
}
