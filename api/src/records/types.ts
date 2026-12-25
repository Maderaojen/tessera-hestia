import { turnsFingerprintOf } from '../contract/sessions.js';
import type {
  LegacySessionStatus, PendingInteraction, Provider, SegmentHandoff, SendDeliveryState, SessionActivity, SessionEndedBy, Turn, TurnPhase,
} from '../contract/index.js';
import type { PastedTextMark } from './pastedText.js';
import type { ModelChoice } from '../contract/models.js';
import type { LaunchScreenKind } from '../contract/launch-screens.js';
import type { PermissionMode, SessionActualPermissionMode } from '../contract/permissions.js';
import type { SessionKind } from '../contract/terminal.js';
import type { TextRange } from '../contract/attachments.js';
import type { QueuedStage, SendWait } from '../contract/send-stages.js';
import type { RuntimeId } from '../contract/runtimes.js';
import type { SessionObservations } from './observations.js';
import type { SpawnSessionFields } from './spawn-fields.js';

// The stored records (registry/index.ts) and the rules read straight off them.
// What a client sees of them is session-dto/index.ts; whether a conversation can
// be resumed or forked, runtimes/conversation-blocks.ts.

// The running CLI's actual permission mode as stored (sync/permissionMode.ts).
export type ActualPermissionModeState = SessionActualPermissionMode & { changedInTerminal: boolean };

// The CLI lifecycle (docs/decisions/0007-session-state-machine.md §1). What the CLI is
// doing within a turn lives in `turnPhase`, not here; every write goes
// through registry/index.ts's lifecycle transition helper.
export type SessionStatus =
  | 'idle' // tmux pane exists, no CLI launched yet
  | 'launching' // CLI command sent, waiting for the pane to settle
  | 'ready' // CLI is up
  | 'dead'; // tmux session no longer exists

export type { LegacySessionStatus, PendingInteraction, Provider, SessionActivity, Turn, TurnPhase };

// LegacySessionStatus — the pre-split status that folded the turn phase in —
// is still what older registry files hold, and still what the public API's
// `status` reports for frontends that predate `turnPhase`.
// TurnPhase is only meaningful while status is 'ready' (ADR §1); any other
// status means there is no turn, whatever is stored. Changed only through
// sync/turnEffects.ts applyTurnEffects; entering 'ready' starts it over at
// 'idle'.

const LEGACY_STATUS: Record<TurnPhase, LegacySessionStatus> = {
  idle: 'ready',
  replying: 'waiting',
  awaiting_approval: 'needs_interaction',
};

// Migration / compatibility: a turn phase as the legacy status of a 'ready'
// session, and back.
export function statusForPhase(phase: TurnPhase): LegacySessionStatus {
  return LEGACY_STATUS[phase];
}

export function turnPhaseOf(status: LegacySessionStatus): TurnPhase | null {
  if (status === 'ready') return 'idle';
  if (status === 'waiting') return 'replying';
  if (status === 'needs_interaction') return 'awaiting_approval';
  return null;
}

/**
 * Changes whenever a conversation's turns do, in a way a recap or a client
 * cares about (ConversationSummary.turnsFingerprint).
 */
export function turnsFingerprint(turns: readonly Turn[]): string {
  return turnsFingerprintOf(turns.length, turns.at(-1));
}

/**
 * The session's active conversation as recorded, whatever its provider.
 * sync/binding.ts activeConversation is the narrower one transcripts are
 * read through: only a conversation of the session's current provider.
 */
export function findActiveConversation(session: Pick<ManagedSession, 'conversations' | 'activeConversationId'>): ConversationSegment | undefined {
  return session.conversations?.find((conversation) => conversation.id === session.activeConversationId);
}

// The current turn's phase, or null when the CLI isn't 'ready' (no turn).
// Records predating the field count as 'idle'.
// What ended a turn: the transcript's own structural end ('transcript'),
// a quiet transcript for a CLI whose transcript can't say ('quiescence'),
// the pane safety net over a transcript still mid-turn ('pane'), the stop
// button ('stop'), or the manual unlock ('manual_resume'). 'hook': the
// CLI's own Stop hook said so (cli-events/),
// the authority wherever the hook is there. 'hook', 'transcript' and
// 'quiescence' are a reply known to be finished; 'pane' is the fallback's
// guess for a CLI without a hook.
export type TurnEndReason = 'hook' | 'transcript' | 'quiescence' | 'pane' | 'stop' | 'manual_resume' | 'cancelled';

export function activeTurnPhase(session: Pick<ManagedSession, 'status' | 'turnPhase'>): TurnPhase | null {
  return session.status === 'ready' ? (session.turnPhase ?? 'idle') : null;
}

/** A turn is under way: a reply being written, or stopped at a question. */
export function isReplying(phase: TurnPhase | null): boolean {
  return phase === 'replying' || phase === 'awaiting_approval';
}

export function legacyStatusOf(session: Pick<ManagedSession, 'status' | 'turnPhase'>): LegacySessionStatus {
  const phase = activeTurnPhase(session);
  return phase ? statusForPhase(phase) : session.status;
}

// Detected from the provider's own transcript first: today this only covers
// Claude's tool-permission prompts (an assistant `tool_use` block with no
// matching `tool_result` yet; see docs/reference/human-in-the-loop.md). The transcript
// alone can't tell a prompt apart from an already-approved tool that is still
// running, so when the adapter can read its pane (paneShowsPermissionPrompt)
// the pane has to confirm the prompt is actually on screen; an unreadable
// pane keeps the transcript's answer. Pane text never raises one on its own.
// (PendingInteraction: see the contract.)

export type PaneActivity = 'busy' | 'idle' | 'unknown';

// A launch screen the CLI is stopped at, recognized from its pane by its
// driver's catalog (runtimes/launch-screen.ts; ADR 0046). While set, app
// sends are held back instead of being typed into it. `screenId`: absent
// from records before ADR 0046 (all of them the trust prompt).
// An unlisted menu also keeps its question and option labels (runtimes/unlisted-menu.ts).
export type StartupPrompt = { kind: LaunchScreenKind; screenId?: string; question?: string; options?: string[]; detectedAt: string };

// What lastError held for the stuck hint before it became its own field
// (stuckSince). Read only to migrate records written then, and written only
// into the public lastError for PWAs cached before contract v1, which may
// show that field as-is.
export const STUCK_HINT_TEXT = '一段時間沒有偵測到任何回應，可能卡在需要手動操作的畫面（例如 slash command 選單），請至終端機確認。';

type TransitionFields = Pick<ManagedSession, 'status'> & Partial<Pick<ManagedSession, 'launchPending' | 'resumePending' | 'clearPending'>>;

/**
 * Whether one of the app's own moves holds the session's CLI: a launch, a
 * /clear or switch, or a recovery claimed before 2026-12-13. The one rule to
 * ask before another move, or before reading the CLI as settled; a new kind
 * of transition is added here. Each claim also sets 'launching' (registry/index.ts),
 * and a session found gone in the middle of one is 'dead' with it still there.
 * What asks about one kind only (its wording, its reconciler, a turn's
 * polling during a /clear) reads that field itself.
 */
export function inTransition(session: TransitionFields): boolean {
  return session.status === 'launching' || !!session.launchPending || !!session.resumePending || !!session.clearPending;
}

/**
 * Narrower than inTransition: a CLI on its way up — not a session gone in the
 * middle of a /clear, where none is. What a held message waits out
 * (services/queuedSend.ts) and a branch line's start looks for (spawn/startup.ts).
 */
export function cliComingUp(session: TransitionFields): boolean {
  return session.status === 'launching' || !!session.launchPending;
}

/**
 * Whether this start of the CLI may still be at a screen before its input
 * box (its trust question, sign-in, an update menu). The start's own state,
 * never read off the conversation: a continued one has its transcript and
 * turns from before. A message since the start says the box was there.
 */
export function cliOpening(session: ManagedSession): boolean {
  if (!session.inputBoxUnseen) return false;
  const startedAt = Date.parse(session.providerLaunchedAt ?? '');
  const spokenAt = [session.lastUserMessageAt, findActiveConversation(session)?.turns.at(-1)?.user.at]
    .map((at) => Date.parse(at ?? ''));
  return !spokenAt.some((at) => at >= startedAt);
}

// The one thing the UI shows about what the CLI is doing right now. Status,
// pendingInteraction, the stuck hint and a pending /clear are independent
// fields that can overlap; this collapses them into a single state by
// priority, so the frontend never has to decide which of two signals wins.
// (SessionActivity: see the contract.)

// First matching rule wins.
// 'replying' only means "sent, not imported yet" — whether the CLI is
// actually working comes from the pane; with no pane reading (unknown) it
// stays 'busy', the conservative "a reply is on its way". Same result as the
// pre-split derivation from the legacy status, for every combination.
export function deriveSessionActivity(
  session: Pick<ManagedSession, 'status' | 'turnPhase' | 'clearPending' | 'stuckSince' | 'paneActivity' | 'startupPrompt'>,
): SessionActivity {
  if (session.status === 'dead') return 'ended';
  if (inTransition(session)) return 'starting';
  if (session.status === 'idle') return 'not_started';
  if (session.startupPrompt) return 'awaiting_approval';
  const phase = activeTurnPhase(session);
  if (phase === 'awaiting_approval') return 'awaiting_approval';
  if (session.stuckSince) return 'stalled';
  if (phase === 'replying' && session.paneActivity !== 'idle') return 'busy';
  return 'idle';
}

// One tmux session's record. Its fields are grouped by who owns them: the
// session's own lifecycle and conversations here, what the poller observes
// of the running CLI (records/observations.ts) and what a branch line or a
// delegate's session carries (records/spawn-fields.ts). The stored record
// is one flat object either way.
export type ManagedSession = SessionCore & SessionObservations & SpawnSessionFields;

type SessionCore = {
  id: string; // uuid, also the suffix of the tmux session name
  tmuxName: string; // `${SESSION_PREFIX}${id}`
  // The tmux server (`tmux -L`) it lives on: TMUX_SOCKET for sessions opened
  // since this was recorded; null or missing for older ones, which stay on
  // the user's default server until they end (multiplexer/tmux/run.ts SocketLookup).
  tmuxSocket?: string | null;
  // Moved in from a tmux opened outside Hestia (external-tmux/): the pane
  // its conversation was in. Private but for server and session
  // (session-dto/index.ts).
  adoptedFrom?: { server: string; tmuxSession: string; paneId: string; panePid: number; at: string } | null;
  // 'terminal': made by 只開終端機 (POST /sessions with `terminal: true`), a
  // shell with no CLI of the app's (terminal/session.ts). Set when it is
  // made; changed at most once, to 'conversation', when a CLI started in it
  // begins a conversation (terminal/cli-conversation.ts, ADR 0080), never
  // back. Absent (every other record) means 'conversation'. Read through isTerminalSession. Not `kind`: the
  // conversation segments' `kind` shares the session's field names.
  sessionKind?: SessionKind;
  cwd: string;
  // Where it was before its folder was renamed or moved, or its project's
  // root changed (relocation/, docs/plans/project-roots.md B4–B5), the
  // latest last: a CLI's transcript that recorded one of these as its
  // folder is still this session's (providers/types.ts LocateOpts).
  // Absent: it never moved. Private (not in the session DTO).
  priorCwds?: string[];
  // 一個 session 永遠恰好屬於一個 project，必填，不可為 null。
  projectId: string;
  // User-facing display name, set via PATCH /sessions/:id — deliberately
  // separate from both tmuxName (internal bookkeeping) and whatever name
  // a provider's own CLI was launched with (e.g. Claude's `-n`, a
  // one-shot, provider-cosmetic thing that isn't even supported by every
  // provider and was never stored here). Renaming this never touches the
  // tmux session or the running CLI process.
  alias: string | null;
  // A name made from its latest turns while it has no alias (the
  // session-naming module):
  // shown when there is no alias, never in place of one. Written only
  // through the module host; left as it was if that module goes.
  autoTitle?: string | null;
  sessionNumber?: number;
  createdAt: string;
  provider: Provider | null;
  /** Runtime implementation of the active CLI; absent only on legacy records. */
  runtimeId?: RuntimeId | null;
  providerSessionId: string | null;
  providerSessionFile: string | null; // resolved lazily; cached once found
  providerLaunchedAt: string | null;
  status: SessionStatus;
  // Why the tmux ended, set when it is found gone or the app ends it
  // (services/sessions.ts reconcileWithTmux; contract SessionEndedBy);
  // cleared once it runs again (registry/lifecycle.ts). null or absent: it
  // runs, or it ended before this was recorded.
  endedBy?: SessionEndedBy | null;
  // Only meaningful while status is 'ready' — read it through
  // activeTurnPhase. Registry load backfills it (see registry/index.ts
  // migrateTurnPhase); optional only so hand-built records (tests, older
  // callers) needn't spell out the default, which is 'idle'.
  turnPhase?: TurnPhase;
  // What said the last turn was over (sync/turnMachine.ts TurnEndReason),
  // written with each move to idle; null while a turn is going. Private:
  // only notifications/index.ts reads it. Absent on records from before it.
  turnEndedBy?: TurnEndReason | null;
  // When the CLI's hook last said a turn ended (cli-events/), whatever the
  // phase was: a change of it is a turn that ended, also one the app had
  // already ended on a guess, or the CLI's own turn while idle
  // (module-host/sessions.ts onTurnEnded). Absent: no hook ever told one.
  cliTurnEndedAt?: string | null;
  lastUserMessageAt: string | null;
  // The text of the most recent message sent via POST /messages (not
  // /respond — this is specifically the "did my chat message actually
  // reach the CLI" tracking, see routes/messages.ts and polling/index.ts's own
  // comments). Reset (along with deliveryUnconfirmedText) every time a
  // new message is sent, so only the latest send is ever tracked.
  lastUserMessageText: string | null;
  // Set once DELIVERY_ECHO_TIMEOUT_MS has passed with no real user-role
  // entry appearing in the transcript since lastUserMessageAt — the
  // message this holds is a "possibly not delivered" flag the frontend
  // shows on that specific pending bubble. null the rest of the time,
  // including once an echo does eventually appear (checked every poll,
  // not just once at the timeout mark).
  deliveryUnconfirmedText: string | null;
  // A real error to show (a failed launch, an unconfirmed restart …); never
  // the stuck hint, which is stuckSince.
  lastError: string | null;
  // Since when a replying turn has looked stuck: nothing in the transcript
  // for STUCK_HINT_MS and a pane that isn't visibly busy (sync/turnMachine.ts).
  // Cleared once anything moves or the turn ends. Absent on older records.
  stuckSince?: string | null;
  // Another CLI process outside this session's own tmux has its active
  // conversation open too (sync/heldElsewhere.ts): where, by its tmux
  // session's name (null: not in a tmux). Two writers on one transcript
  // interleave it. null otherwise; absent on older records.
  heldElsewhere?: { tmuxSession: string | null } | null;
  pendingInteraction: PendingInteraction | null;
  turns: Turn[]; // finalized turns delivered to the frontend so far
  // Which transcript file `turns` was accumulated from. A relaunch (manual
  // or auto-restart-on-crash) points providerSessionFile at a brand new
  // file whose own turn numbering starts back at 0 — comparing against this
  // (instead of assuming turns.length always means "already-seen count in
  // the current file") is what lets polling/index.ts tell "new file, start over"
  // apart from "same file, more turns appended".
  turnsSourceFile: string | null;
  // Persisted launch context is backend-only except for its non-path identity projection.
  launchProfile?: LaunchProfileSnapshot | null;
  // Conversation history is segmented within this long-lived tmux container.
  // Legacy top-level turns remain temporarily available to older internal callers.
  activeConversationId?: string | null;
  conversations?: ConversationSegment[];
  // Persisted provisional launch attempt. It is not a conversation until
  // provider liveness is positively confirmed, and its private profile
  // snapshot never crosses the public DTO boundary.
  launchPending?: PendingLaunchAttempt | null;
  // Made by a create-and-launch (POST /sessions with `launch`,
  // sync/draftLaunch.ts) whose CLI isn't confirmed yet: should that
  // first launch be cancelled or fail, the whole session is discarded, as
  // if it had never been made. Cleared once the CLI is confirmed. Private
  // (session-dto/index.ts).
  draftLaunch?: DraftLaunch | null;
  // This start of the CLI hasn't been seen at its own input box yet: set by
  // every commit of a start (new, continued, /clear, handoff), whatever its
  // conversation holds already, and cleared by the first look that finds the
  // box (sync/startupPrompt.ts). Read through cliOpening. Absent on a CLI
  // started before this was recorded: taken as seen.
  inputBoxUnseen?: boolean;
  // A message the host holds until its CLI can take it (capability
  // send_queue; services/queuedSend.ts): kept on
  // the record so a restart picks it up; taken off before it is typed, so
  // it never goes in twice. Absent on older records.
  queuedSend?: QueuedSend | null;
  // A dead-session resume is explicitly claimed before creating or
  // sending to tmux. Persisted so a process restart can inspect liveness but
  // never re-send the command automatically.
  resumePending?: PendingResumeAttempt | null;
  // A CLI /clear or Claude conversation switch is a durable two-step operation. argv and IDs are private
  // launch data; pollers may observe the phase after a restart but never replay
  // a command whose delivery could be uncertain.
  clearPending?: PendingClearAttempt | null;
  // When the user deleted the session (DELETE /sessions/:id): it sits in
  // the project's trash until restored or purged. A visibility flag, not a
  // lifecycle status — a trashed record is always 'dead'. Absent or null
  // (every record from before the trash) means live; see isTrashed.
  deletedAt?: string | null;
};

/**
 * Whether the record is in the trash. Only a non-empty string counts, so a
 * record from before the trash, or one with a damaged value, stays live
 * rather than vanishing.
 */
export function isTrashed(session: Pick<ManagedSession, 'deletedAt'>): boolean {
  return typeof session.deletedAt === 'string' && session.deletedAt !== '';
}

export type QueuedSend = {
  text: string;
  pastes: TextRange[];
  // When the host took it (the user's send).
  at: string;
  stage: QueuedStage;
  since: string;
  // Why its start failed (start_failed).
  reason: string | null;
  // What it waits on (waiting_answer); absent on a record from before: `answer`.
  waiting?: SendWait | null;
  // The conversation it was for, when its CLI ended before taking it: what
  // 繼續 goes back to. Absent: for a CLI that never came up.
  conversationId?: string | null;
};

/** What the user sent that a CLI never took in when it ended (sync/untakenSends.ts). */
export type UntakenSends = {
  queuedSend: QueuedSend;
  /** The conversation's own tracked sends without the ones kept: they aren't its any more. */
  unconfirmedSends: OutgoingSend[];
};

export type DraftLaunch = {
  // The project was made for this session (POST /sessions by a name no
  // project had): discarded with it when nothing else came to it.
  createdProject: boolean;
};

export type PendingResumeAttempt = {
  attemptId: string;
  conversationId: string;
  startedAt: string;
};

// Also carries a switch to an earlier conversation ("continue #1 in this
// tmux"): the same exit-then-launch-in-the-same-tmux machinery, except the
// launch is its runtime's resume (`claude --resume <id>`) and success reopens
// that conversation rather than starting a new one. `targetConversationId`
// set is what makes it a switch.
export type PendingClearAttempt = {
  attemptId: string;
  /** An old targetConversationId marks a switch during registry migration. */
  operation?: 'clear' | 'conversation_switch';
  // The conversation being left. A switch can start from no running
  // conversation at all (idle / dead tmux), hence nullable.
  conversationId: string | null;
  /** Runtime-neutral identity; optional only for pre-runtime legacy records. */
  provider?: Provider;
  runtimeId?: RuntimeId;
  newProviderSessionId: string | null;
  /** Reserved when clear is claimed; stable across registry reloads. */
  newConversationId?: string;
  launchArgv: string[];
  startedAt: string;
  previousStatus: SessionStatus;
  // The turn phase a rollback to a 'ready' previousStatus puts back (absent:
  // 'idle'). A rollback returns to the same running CLI, so its turn
  // carries on rather than starting over.
  previousTurnPhase?: TurnPhase;
  // 'awaiting_force': the running CLI didn't exit in time, or can't be
  // asked to — waiting on the user to allow a forced pane reset, or cancel.
  phase: 'waiting_exit' | 'awaiting_force' | 'launching';
  delivery?: 'not_sent' | 'exit_uncertain' | 'launch_uncertain' | 'confirmed';
  launchStartedAt: string | null;
  targetConversationId?: string | null;
  // Which CLI the exit is waited on (liveness identity) — the running one
  // may not be Claude when switching. Absent means Claude (a /clear).
  exitProvider?: Provider | null;
  // When the exit was requested; a switch asks the user to force it once
  // this is older than RUNTIME_EXIT_TIMEOUT_MS.
  exitRequestedAt?: string | null;
  // A handoff to another launch profile (continuity/): the new conversation
  // runs this profile instead of the one being left, and both segments
  // record a provider_switch. Absent: an ordinary /clear on the same profile.
  launchProfile?: LaunchProfileSnapshot;
};

export type PendingLaunchAttempt = {
  provider: Provider;
  runtimeId?: RuntimeId;
  providerSessionId: string | null;
  providerLaunchedAt: string;
  previousStatus: SessionStatus;
  // As PendingClearAttempt's.
  previousTurnPhase?: TurnPhase;
  launchProfile: LaunchProfileSnapshot;
  // A branch line's launch, forking the conversation it came from (the
  // conversation it starts is a 'fork' one).
  fork?: { fromSessionId: string; fromConversationId: string };
  // The name the user gave the conversation at launch (POST /launch's name), if any.
  name?: string;
};

export type ConversationSegment = {
  id: string;
  sequence: number;
  kind: 'cli';
  provider: Provider | null;
  runtimeId?: RuntimeId | null;
  launchProfile: LaunchProfileSnapshot | null;
  // The name the user gave it at launch; absent when none (and on older records).
  name?: string;
  providerSessionId: string | null;
  startedAt: string;
  endedAt: string | null;
  // 'terminal': a CLI the user started in a terminal session, which made it
  // this conversation (terminal/cli-conversation.ts, ADR 0080).
  startReason: 'launch' | 'provider_switch' | 'relaunch' | 'clear' | 'legacy_migration' | 'runtime_recovery' | 'fork' | 'adopted' | 'terminal' | 'cli_resume';
  endReason: 'relaunch' | 'provider_switch' | 'clear' | 'cli_resume' | 'cli_exit' | 'unknown' | null;
  transcript: {
    state: 'pending' | 'resolved' | 'not_found' | 'ambiguous' | 'legacy_unverified';
    file: string | null;
    identity: 'pinned_id' | 'verified_metadata' | 'claude_clear_heuristic' | null;
  };
  // Number of provider turns already present when a recovered runtime was
  // attached. Private checkpoint; never part of the browser DTO.
  transcriptTurnOffset?: number | null;
  lastUserMessageAt: string | null;
  lastUserMessageText: string | null;
  deliveryUnconfirmedText: string | null;
  // App sends not yet seen in the transcript (sync/delivery.ts). Absent on
  // records written before tracking existed, which means none.
  unconfirmedSends?: OutgoingSend[];
  // The latest send's delivery state (sync/delivery.ts nextDeliveryState),
  // as the session DTO's deliveryState. Absent on records written before it.
  deliveryState?: SendDeliveryState | null;
  // Transcript times of the messages typed in the terminal rather than sent
  // by the app (the latest ones), so the chat can mark them.
  terminalMessageAts?: string[];
  // The terminal as its CLI left it when it ended (sync/exitScreen.ts);
  // absent when not read, and on older records.
  exitScreen?: { at: string; text: string } | null;
  // The parts of the app's latest sends that were pasted text
  // (pastedText.ts), so the chat can show each as one block.
  pastedTexts?: PastedTextMark[];
  pendingInteraction: PendingInteraction | null;
  transcriptError: string | null;
  turns: Turn[];
  // What the app last switched this conversation's model to (routes/
  // models.ts). Absent: never switched from the app.
  model?: ModelChoice | null;
  // The handoff this conversation started from (continuity/), with its
  // brief's file (relative to cwd; never in a DTO).
  handoff?: SegmentHandoffRecord | null;
};

export type SegmentHandoffRecord = SegmentHandoff & { briefFile: string | null };

/** One app send not yet seen as a user message in the CLI's transcript. */
export type OutgoingSend = {
  text: string;
  at: string;
  // Set once DELIVERY_ECHO_TIMEOUT_MS passed with no echo: shown to the
  // user as possibly undelivered, with its text kept for resending.
  flagged: boolean;
  // Sent while an earlier reply was still being written. The CLI holds such
  // a message until it can take it, so its echo timeout only runs while no
  // reply is in progress (see sync/delivery.ts reconcileSends).
  midReply?: boolean;
  // When the CLI was seen starting a turn right after this send (made from
  // idle): it took the message in, though its text may only reach the
  // transcript later — Codex 0.161.0 compacts a long conversation first.
  // Holds back the echo timeout (see sync/delivery.ts reconcileSends).
  receivedAt?: string;
  // The CLI took it back before any reply (an Esc while nothing was
  // written; sync/cancelledSend.ts): flagged too, and never confirmed by the
  // user record the CLI leaves in its transcript.
  cancelled?: true;
};

export type LaunchProfileSnapshot = {
  id: string;
  provider: Provider;
  runtimeId?: RuntimeId;
  // 'native', or the id of the account source (accounts/) whose account
  // it runs; a snapshot older than sources names its source the same way.
  source: string;
  // The account's name in its source (not native).
  profileName?: string;
  home?: string;
  conversationRoot?: string;
  // Snapshot native CLI options at launch so a future explicit resume does
  // not silently inherit edited profile settings.
  args?: string[];
  // kind: 'native', or the account source again. `executable` is what ran
  // it then: native, the CLI itself; a source's account, only the
  // fallback for when the source finds none now (it decides at launch).
  delegate: { kind: string; executable: string };
  // The launch permission mode (contract/permissions.ts) this conversation
  // was started in; /clear and resume start it the same way. Absent:
  // cli_default (nothing passed), as for every snapshot older than modes.
  permissionMode?: PermissionMode;
  // A conversation moved in from a tmux outside Hestia whose CLI's shared
  // background server holds it (Codex's app-server daemon): its resumes go
  // through that server. Absent: on its own, as every other launch.
  attach?: 'daemon';
};
