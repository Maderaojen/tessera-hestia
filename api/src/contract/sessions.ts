import type { TurnProcessBrief } from './process.js';
import type { TextAttachment, TextRange } from './attachments.js';
import type { ErrorCode, ErrorParams } from './errors.js';
import type { BriefNoteCode, HandoffConfirm, HandoffSource, HandoffTrigger } from './continuity.js';
import type { Provider, RuntimeId } from './runtimes.js';
import type { PermissionMode, SessionActualPermissionMode } from './permissions.js';
import type { SpawnClosable } from './workspace.js';
import type { StartupPromptState } from './launch-screens.js';
import type { SessionKind, TerminalSessionInfo } from './terminal.js';
import type { AgentStateReading } from './agentState.js';
import type { SendStage, SendWait } from './send-stages.js';

// What the API sends about tmux sessions and their conversations. The API
// builds these in api/src/session-dto/index.ts (toPublicManagedSession,
// toPublicConversation), typed against these declarations so the two can't
// drift; the web app reads them as they are.

// Non-printable keys a human might need to send by hand to drive a CLI's
// local UI (permission menus, /status-style panels, ...; POST
// /sessions/:id/respond). Verified by hand against Claude Code 2.1.276:
// Right/Right/Enter navigates a panel's tab bar, Escape dismisses one, and
// typing a bare digit (ordinary literal text, not a control key) jumps
// straight to that numbered menu option.
export const CONTROL_KEYS = ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'C-c'] as const;
export type ControlKey = (typeof CONTROL_KEYS)[number];

/**
 * How long a launched CLI gets to come up (sync/startup.ts judgeStartup).
 * Past the grace, a shell still on screen with no sign the launch line ran
 * is a busy host, waited on and shown as slow, up to the give-up time.
 */
export const LAUNCH_STARTUP_GRACE_MS = 30_000;
export const LAUNCH_STARTUP_GIVE_UP_MS = 3 * 60_000;

/** The CLI lifecycle (docs/decisions/0007-session-state-machine.md §1). */
export type SessionLifecycle = 'idle' | 'launching' | 'ready' | 'dead';

/**
 * The pre-split status that folded the turn phase in.
 * @deprecated Contract v1: read `activity` and `turnPhase`.
 * Still sent for PWAs cached before them; see "相容性與棄用" in
 * docs/reference/api-contract-v1.md.
 */
export type LegacySessionStatus = SessionLifecycle | 'waiting' | 'needs_interaction';

/** The phase of the current turn; null while the CLI isn't running. */
export type TurnPhase = 'idle' | 'replying' | 'awaiting_approval';

/**
 * The one "what is the CLI doing right now" state, derived by the API from
 * the lifecycle, the turn, a pending prompt or restart and the CLI's pane
 * (the rules are in records/types.ts). Exactly one at a time.
 */
export type SessionActivity = 'ended' | 'starting' | 'not_started' | 'awaiting_approval' | 'stalled' | 'busy' | 'idle';

/**
 * One row of a prompt the CLI shows, as read from its screen. `number` is
 * the number the CLI shows (null for a multi-select question's "Next" row).
 * `freeText`: the row the user types an answer into (its `label` is what is
 * typed there so far, '' when nothing is). `amendable`: a permission row
 * that can carry a note to the CLI along with the choice. `checked`: a
 * multi-select question's checkbox, null elsewhere.
 */
export type InteractionOption = {
  number: number | null;
  label: string;
  description: string | null;
  freeText: boolean;
  amendable: boolean;
  checked: boolean | null;
};

/**
 * A prompt the CLI is showing and waiting on, as read from its screen:
 * a tool permission, a question it asks, or the review of its answers
 * before they are submitted. `detail`: what the prompt is about (a
 * permission's command, the answers under review), '\n'-separated.
 * `steps`: a question that is one of several, each with whether it is
 * answered yet; null for a single question.
 */
export type InteractionScreen = {
  kind: 'permission' | 'question' | 'review';
  title: string;
  detail: string | null;
  options: InteractionOption[];
  multiSelect: boolean;
  steps: { label: string; answered: boolean }[] | null;
};

// `screen` (contract v1 addition): the prompt as read from the CLI's screen,
// which the app can answer (POST /sessions/:id/interaction). Absent when
// only the transcript knows of it. A prompt only the screen shows (Claude
// Code 2.1.284 writes nothing while one waits) has kind 'question' for
// AskUserQuestion, a `toolUseId` starting "pane:" and `input` null.
export type PendingInteraction = {
  kind: 'tool_permission' | 'question';
  toolUseId: string;
  toolName: string;
  input: unknown;
  detectedAt: string;
  screen?: InteractionScreen;
  // `unrecognized` (contract v1 addition): the CLI's screen shows it waits
  // on a choice (a menu under its cursor) that the API can't read, so there
  // is no `screen`; the client offers the terminal and its keys. Absent
  // otherwise. Its toolUseId starts "pane-unrecognized:".
  unrecognized?: true;
};

// `attachments`: the uploads a message refers to, recognized by the API
// (contract v1; absent from older APIs, and from stored turns).
// fromTerminal: typed straight into the CLI's terminal, not sent by the app.
// pastes (capability composer_attachments): the parts of `text` the app
// sent as pasted text, which a client may show as one block each.
// shellOutput (capability turn_shell_output): what a `!` command printed,
// when the CLI's transcript records it (Claude Code's bash mode); absent
// otherwise, and from older APIs.
export type ShellOutput = { stdout: string; stderr: string };

/**
 * Where the latest send is on its way, as the backend decides it
 * (capability `delivery_state`):
 * - `awaiting`: sent, no evidence yet, still within the CLI's grace;
 * - `unconfirmed`: past the grace with no evidence, in the transcript or
 *   from the pane (shown as possibly undelivered);
 * - `confirmed`: in the transcript, or the CLI seen taking it in;
 * - `cancelled`: the CLI took it back before any reply.
 * Only added to: a client reads a state it doesn't know as none.
 */
export type DeliveryState = 'awaiting' | 'unconfirmed' | 'confirmed' | 'cancelled';
/**
 * The latest send's stage (send-stages.ts; docs/specs/message-life.md),
 * since when (ISO), and which send (`sentAt`: its lastUserMessageAt, or
 * when the host took it while it waits, `queuedSend.sentAt`). The stages
 * before it is typed (`starting`, `waiting_answer`, `start_failed`) come
 * only from a host with capability send_queue; `reason`: why its start
 * failed (the host's words), on `start_failed` only; `waiting`: what it
 * waits on (SEND_WAITS), on `waiting_answer` only.
 */
export type SendDeliveryState = { state: SendStage; since: string; sentAt: string; reason?: string | null; waiting?: SendWait };
/**
 * A message the host holds until its CLI can take it (capability
 * send_queue; docs/specs/message-life.md): the words as sent, their pasted
 * parts, the files named in them, and when the host took it.
 * `conversationId`: at `start_failed`, the conversation whose CLI ended
 * before taking it (continuing that one sends it); absent for a CLI that
 * never came up, and from older APIs.
 */
export type QueuedSendDto = { text: string; pastes: TextRange[]; attachments: TextAttachment[]; sentAt: string; conversationId?: string };
export type UserMessage = { text: string; at: string | null; attachments?: TextAttachment[]; pastes?: TextRange[]; fromTerminal?: true; shellOutput?: ShellOutput };

/** Whether `text` is a `!` shell command (starts with `!` and names a command). */
export function isBangCommand(text: string): boolean {
  return text.startsWith('!') && text.trim().length > 1;
}

// POST /sessions/:id/messages with `takeable: true`: a module took the send
// instead of typing it into the CLI (module-host/types.ts takeSend). The
// answer is the session as it was (202) plus which module took it and its
// own id for what it does with it (the shell-commands module: its run).
export type SendTaken = { module: string; id: string };

export type Turn = {
  index: number;
  user: UserMessage;
  // Messages sent while this turn's reply was still being written, which
  // the CLI took in mid-turn rather than as turns of their own.
  followUps?: UserMessage[];
  // `interrupted`: the user stopped this reply mid-generation; `text` is
  // what had been written by then (possibly nothing). How that shows is the
  // client's call. Absent when it wasn't interrupted.
  //
  // A contract-v1 API still appends the old marker '（已中斷）' to `text`
  // of an interrupted reply, for PWAs cached before this flag; a client
  // reading `interrupted` takes that suffix off (see "相容性與棄用"
  // in docs/reference/api-contract-v1.md).
  //
  // `at`: when the reply's first text was written. `endedAt`: when its
  // last text was, absent while it is the same as `at` (one text block, or
  // a turn stored before this field); a client that doesn't know it shows
  // `at` as before.
  assistant: { text: string; at: string | null; endedAt?: string; interrupted?: true };
};

// A turn as GET /sessions/:id/conversations/:id sends it: `process`
// (capability `turn_process`) is read from the transcript for the request
// and is never part of a stored turn.
export type PublicTurn = Turn & { process?: TurnProcessBrief };

/** When a reply's last text was written: `endedAt`, else `at`. */
export function replyLastAt(assistant: Pick<Turn['assistant'], 'at' | 'endedAt'>): string | null {
  return assistant.endedAt ?? assistant.at;
}

/** @deprecated Contract v1: the marker appended for cached PWAs. */
export const LEGACY_INTERRUPTED_MARKER = '（已中斷）';

// 'fork': a branch line's first conversation, forked from another one's
// memory (the `fork` capability). 'adopted': a conversation begun in a tmux
// outside Hestia and continued here (the `external_tmux` capability); its
// earlier turns were made in the terminal.
// 'terminal' (capability terminal_cli_conversation): a CLI started in a
// terminal session made it this conversation; older clients take an
// unknown reason as a plain start.
export type ConversationStartReason = 'launch' | 'provider_switch' | 'relaunch' | 'clear' | 'legacy_migration' | 'runtime_recovery' | 'fork' | 'adopted' | 'terminal' | 'cli_resume';

/**
 * The handoff a conversation started from (capability `handoff_brief`;
 * docs/specs/session-timeline.md §4.1): which handoff, who wrote its brief
 * and what was asked of the CLI taking over. Its brief is read with GET
 * /sessions/:id/continuity/handoffs/:handoffId/brief. One `derived` from an
 * older handoff's briefing message knows only the id's first 8 characters,
 * and nothing else.
 */
export type SegmentHandoff = {
  handoffId: string;
  trigger: HandoffTrigger | null;
  fromConversationId: string | null;
  // Who wrote the brief's main part (ContinuityHandoff.briefSource).
  briefSource: 'self' | 'mechanical' | 'incoming' | null;
  // Who was to write it (ContinuityHandoff.source): 'self_then_mechanical'
  // with briefSource 'mechanical' means the LLM being left didn't manage;
  // briefNote says why (in the brief's words), briefNoteCode as a code the
  // app words itself (absent on records written before it).
  source: HandoffSource | null;
  briefNote: string | null;
  briefNoteCode?: BriefNoteCode | null;
  confirm: HandoffConfirm | null;
  // 'incoming' and waiting for the user: whether the CLI taking over added
  // its notes to the brief. null when not known (not yet, or it was told to
  // carry on — then it is never judged).
  briefAmended: boolean | null;
  derived?: boolean;
};
export type ConversationEndReason = 'relaunch' | 'provider_switch' | 'clear' | 'cli_resume' | 'cli_exit' | 'unknown' | null;
export type TranscriptState = 'pending' | 'resolved' | 'not_found' | 'ambiguous' | 'legacy_unverified';
export type TranscriptIdentity = 'pinned_id' | 'verified_metadata' | 'claude_clear_heuristic' | null;
/** 'native', or the opaque id of the account source the conversation's account came from. */
export type ProfileSource = 'native' | (string & {});
/**
 * The account a launch ran as: its id (the account-status id; opaque to a
 * client, ADR 0044) and its name in its source (`default` for the CLI's
 * own account). Absent from a backend older than account sources, and
 * accountId from a launch that names no account.
 */
export type LaunchAccountFields = { accountId?: string; accountName?: string };

/**
 * ConversationSummary.turnsFingerprint of a conversation with `count` turns
 * ending in `last`: what a client compares turns it kept against (the web's
 * turn cache) without having all of them.
 */
export function turnsFingerprintOf(count: number, last: Pick<Turn, 'assistant' | 'followUps'> | undefined): string {
  // A follow-up (Turn.followUps) can join the last turn without its reply
  // changing; the suffix only appears once there is one.
  const followUps = last?.followUps?.length ? `:${last.followUps.length}` : '';
  // And being marked interrupted can land after its text did.
  const interrupted = last?.assistant.interrupted ? ':i' : '';
  return `${count}:${last?.assistant.text.length ?? 0}${followUps}${interrupted}`;
}

/**
 * Whether the app offers one of a session's lifecycle actions now
 * (continue a conversation, start a new one, end the tmux), decided once by
 * the API (api/src/runtimes/lifecycle-offers.ts) — the same rule the action
 * itself is refused by, so a client shows what the API will accept.
 * - `ready`: offer it.
 * - `confirm` / `leave_running`: offer it, but it ends a CLI running now:
 *   ask first.
 * - `blocked`: show it disabled; `code` is an error code (errors.ts) for a
 *   client to word, the one the action would be refused with.
 * - `hidden`: it doesn't apply here (the runtime can't, a terminal
 *   session, an ended tmux, …): don't show it.
 */
export type LifecycleOffer =
  | { state: 'ready' }
  | { state: 'confirm'; reason: 'leave_running' }
  | { state: 'blocked'; code: ErrorCode; params?: ErrorParams }
  | { state: 'hidden' };

/**
 * A session's lifecycle offers: continue its active conversation (POST
 * /sessions/:id/recover, or …/conversations/:active/resume), start a new
 * conversation (POST /sessions/:id/clear), end its tmux (POST
 * /sessions/:id/close).
 */
export type SessionLifecycleOffers = {
  continueActive: LifecycleOffer;
  newConversation: LifecycleOffer;
  close: LifecycleOffer;
};

/** A conversation's: continue it in its session's tmux (POST …/conversations/:id/resume). */
export type ConversationLifecycleOffers = {
  continue: LifecycleOffer;
};

/** One conversation of a session, as listed on the session (no turns). */
export type ConversationSummary = {
  id: string;
  sequence: number;
  provider: Provider | null;
  runtimeId?: RuntimeId | null;
  startedAt: string;
  endedAt: string | null;
  startReason: ConversationStartReason;
  endReason: ConversationEndReason;
  transcriptState: TranscriptState;
  transcriptError: string | null;
  turnsCount: number;
  // Changes on a new turn and also when the last turn's reply grows in
  // place, which turnsCount alone can't show: the signal to reload.
  turnsFingerprint: string;
  // Whether it can be continued now (LifecycleOffer). Absent from APIs
  // before it (2026-12-13).
  offers?: ConversationLifecycleOffers;
  // Deprecated 2026-12-13 for `offers.continue`; removal in
  // docs/internal/watch-list.md. Why this conversation itself can't be
  // continued in its tmux (not a passing state of the session); null if it
  // can. `resumeBlocked` is the same as an error code (contract/errors.ts)
  // for a client to word itself; `resumeBlockedReason` is the API's own text.
  resumeBlockedReason: string | null;
  resumeBlocked?: null | { code: ErrorCode; params?: ErrorParams };
  // The name the user gave it at launch; null when none. Absent from a
  // backend without `conversation_name`.
  name?: string | null;
  // permissionMode: the launch permission mode it was started in
  // (permissions.ts); absent from a backend without `permission_modes`.
  launchProfile: null | ({ id: string; source: ProfileSource; runtimeId?: RuntimeId; profileName?: string; permissionMode?: PermissionMode } & LaunchAccountFields);
  // The handoff this conversation started from; null when none (or not
  // known). Absent from a backend without `handoff_brief`.
  handoff?: SegmentHandoff | null;
  // How many times the user spoke (follow-ups included, a handoff's own
  // messages not): the chat's 輪. null while the transcript isn't
  // resolved. Absent from a backend without `session_timeline`.
  userMessagesCount?: number | null;
  // When the terminal as its CLI left it on ending was kept (GET
  // …/exit-screen has it); null when it wasn't. Absent from a backend
  // without `exit_screen`.
  exitScreenAt?: string | null;
};

/** GET /sessions/:id/conversations/:conversationId/exit-screen (capability exit_screen; the user's login only). */
export type ConversationExitScreen = { at: string; text: string };

/** GET /sessions/:id/conversations/:conversationId. */
export type ConversationDetail = {
  id: string;
  sequence: number;
  kind: 'cli';
  provider: Provider | null;
  runtimeId?: RuntimeId | null;
  // As ConversationSummary's.
  name?: string | null;
  launchProfile: null | ({ id: string; provider: Provider; runtimeId?: RuntimeId; source: ProfileSource; profileName?: string; permissionMode?: PermissionMode } & LaunchAccountFields);
  startedAt: string;
  endedAt: string | null;
  startReason: ConversationStartReason;
  endReason: ConversationEndReason;
  transcript: { state: TranscriptState; identity: TranscriptIdentity };
  lastUserMessageAt: string | null;
  lastUserMessageText: string | null;
  deliveryUnconfirmedText: string | null;
  pendingInteraction: PendingInteraction | null;
  transcriptError: string | null;
  turns: PublicTurn[];
  handoff?: SegmentHandoff | null;
  userMessagesCount?: number | null;
  // Asked for a page of the turns (?last=N, ?from=index, ?before=index&limit=N):
  // how many turns come before the first one sent. Absent when every turn
  // was sent (and from a backend before pages, which always sends them all).
  olderTurns?: number;
};

export type PendingPhase = 'waiting_exit' | 'awaiting_force' | 'launching';
export type PendingDelivery = 'not_sent' | 'exit_uncertain' | 'launch_uncertain' | 'confirmed';

/**
 * The git checkout the CLI is working in: the folder its transcript last
 * recorded (it follows the CLI into a worktree), else the session's own.
 */
export type SessionWorkspace = {
  // Top folder of the checkout.
  root: string;
  // null: detached HEAD.
  branch: string | null;
  // A worktree added with `git worktree add`, not the repo's main checkout.
  linkedWorktree: boolean;
  // The branch is the repo's default (origin's HEAD, else main or master).
  defaultBranch: boolean;
  // The project root (GET /projects/:id/repos) the git view reads this
  // checkout under — where the CLI's folder is, not where the session
  // started; null when none of the project's roots holds it. Absent from
  // workspaces saved before it existed (capability session_project_root, ADR 0061).
  projectRoot?: string | null;
};

export type SessionForkOrigin = { forkId: string; fromSessionId: string; fromConversationId: string; sharedFolder: boolean };
// A delegate's session: the delegation it works on, and the session and
// conversation that delegated it (null once the delegation no longer knows).
export type SessionDelegationOrigin = { delegationId: string; fromSessionId: string | null; fromConversationId: string | null };

/**
 * A tmux session and the CLI in it. The optional fields are always sent by
 * a contract-v1 API; they are optional because clients also hold copies
 * cached from APIs that predate them.
 */
export type SessionDto = {
  id: string;
  tmuxName: string;
  // The tmux server it is on (`tmux -L <tmuxSocket> attach -t <tmuxName>`);
  // null: the default server.
  tmuxSocket?: string | null;
  cwd: string;
  projectId: string;
  alias: string | null;
  // A name made from its latest turns, for a session without an alias: a
  // client shows alias, else this, else its own default. null when there
  // is none; absent from a backend before it (capability session_naming
  // says one is being made).
  autoTitle?: string | null;
  sessionNumber?: number;
  createdAt: string;
  provider: Provider | null;
  runtimeId?: RuntimeId | null;
  providerLaunchedAt: string | null;
  // When anything last happened in its active conversation: the last
  // reply (or message), else the last send, else when the tmux opened.
  // What lists sort by. Absent from APIs before contract v1.
  lastActivityAt?: string;
  // null while the CLI isn't running ('ready'): there is no turn then.
  turnPhase: TurnPhase | null;
  // The pre-agent-state "what the CLI is doing"; still sent for clients
  // before agentState, and what says why agentState is null (ended,
  // starting, not_started).
  activity: SessionActivity;
  // What the agent is doing, in the one set every CLI is put into, and
  // where that was read from (contract/agentState.ts): null while no CLI
  // runs. Absent from APIs before it: read it through agentStateOf.
  agentState?: AgentStateReading | null;
  // Why its tmux ended (capability session_end): see SessionEndedBy. null
  // while the tmux runs, and for one that ended before the reason was
  // recorded; absent from APIs before it (read both as unknown).
  endedBy?: SessionEndedBy | null;
  // How many of the CLI's own background subagents are still running —
  // possibly after its turn ended, while `activity` is already 'idle'. Only
  // an indicator: the session takes messages as usual meanwhile. Absent
  // from APIs before it (read as 0).
  backgroundAgents?: number;
  // The CLI is on a turn it started by itself — woken by a background
  // subagent's or task's result — while `activity` is 'idle'. Only an
  // indicator, like backgroundAgents. Absent from APIs before it (false).
  backgroundTurn?: boolean;
  // The permission mode the running CLI is actually in, by its own
  // transcript (ADR 0027): null while it can't be told (no CLI running, no
  // record yet, a CLI that doesn't record it). permissionModeChangedInTerminal:
  // it differs from the mode the CLI was launched in (for a CLI-default
  // launch: from the conversation's first recorded mode). Absent from APIs
  // before them (null, false).
  actualPermissionMode?: SessionActualPermissionMode | null;
  permissionModeChangedInTerminal?: boolean;
  // The model the running CLI last answered with, as the CLI names it
  // (`claude-opus-5-5`, `gpt-6.1-sol`), by its own transcript; null while
  // it can't be told (no CLI running, no reply yet, a CLI whose model isn't
  // read). Display only. Absent from APIs before it (read as null).
  cliModel?: string | null;
  // The next message the CLI itself suggests (Claude Code's dim ghost text
  // in its empty input box), only while it is idle at its prompt; null
  // otherwise. The app only offers it — it is never typed into the CLI
  // unless the user sends it as an ordinary message. Absent from APIs
  // before it (read as null).
  cliSuggestion?: string | null;
  // A /clear restart in progress (not a conversation switch).
  clearPending: null | { runtimeId: RuntimeId; phase: PendingPhase; delivery: PendingDelivery };
  // A switch to an earlier conversation in progress. 'awaiting_force': the
  // running CLI didn't exit — the user decides whether to force it.
  conversationSwitch: null | { targetConversationId: string; phase: PendingPhase };
  // When the launch still waiting for its startup to be confirmed was sent;
  // null when none is. Absent from backends before it was added.
  launchStartedAt?: string | null;
  lastUserMessageAt: string | null;
  lastUserMessageText: string | null;
  deliveryUnconfirmedText: string | null;
  // The latest send's delivery (SendDeliveryState); null when nothing is
  // tracked (no send, a `/` command, a `!` command the CLI doesn't record).
  // Absent from backends before it (capability `delivery_state`): a client
  // goes by deliveryUnconfirmedText alone.
  deliveryState?: SendDeliveryState | null;
  // The message the host holds until its CLI can take it (capability
  // send_queue): shown as the user's, its stage in deliveryState. null
  // otherwise; absent from backends before it.
  queuedSend?: QueuedSendDto | null;
  // Sends the CLI's transcript never showed, oldest first, kept so they can
  // be put back into the composer or dismissed. `cancelled`: the CLI took
  // it back before any reply (an Esc; the text went back into its input
  // box, which the app emptied). Absent from backends before it: a client
  // reads every entry as possibly undelivered.
  undeliveredMessages?: { text: string; sentAt: string; cancelled?: true }[];
  // Sends made while a reply was still being written that the CLI has not
  // taken in yet (held in its own queue), oldest first. Absent from
  // backends before it was added.
  queuedMessages?: { text: string; sentAt: string }[];
  // A launch screen the CLI is stopped at (its trust prompt, an update
  // menu, sign-in, …; launch-screens.ts). Sends are held back until it is gone.
  startupPrompt?: null | StartupPromptState;
  // The account-status id of the account the running CLI uses; null when
  // it can't be told or its quota can't be read.
  quotaAccountId?: string | null;
  // Deprecated 2026-12-13 for `offers.continueActive`; removal in
  // docs/internal/watch-list.md. Whether POST /sessions/:id/recover can
  // resume this dead tmux's conversation.
  recoverable?: boolean;
  // What of its lifecycle the app offers now (LifecycleOffer). Absent from
  // APIs before it (2026-12-13).
  offers?: SessionLifecycleOffers;
  // null: not in a git checkout, or not looked at yet. Absent from APIs
  // before it.
  workspace?: SessionWorkspace | null;
  // A real error to show. (A contract-v1 API still puts the stuck hint's
  // text here while stuckSince is set, for PWAs cached before it; read
  // stuckSince for that.)
  lastError: string | null;
  // Since when the reply in progress has looked stuck (activity 'stalled'
  // says the same); null otherwise. Absent from APIs before contract v1.
  stuckSince?: string | null;
  pendingInteraction: PendingInteraction | null;
  activeConversationId: string | null;
  conversations: ConversationSummary[];
  // A branch line: the fork it is, and the session and conversation it was
  // forked from (GET /forks/:forkId has the rest); `sharedFolder` when it
  // works in that session's own folder. null otherwise; absent from APIs
  // before the `fork` capability.
  fork?: SessionForkOrigin | null;
  // A delegate's session: the delegation it works on and where that was
  // started (GET /delegations/:id has the rest). null otherwise; absent from
  // APIs before the `delegation_origin` capability.
  delegation?: SessionDelegationOrigin | null;
  // A branch line's or delegate's session that looks finished and may be
  // closed (workspace.ts SpawnClosable); null otherwise. Re-checked at most
  // every CLOSABLE_REFRESH_MS (30 s), so it can lag a merge a little.
  // Absent from APIs before it.
  closable?: SpawnClosable | null;
  // When this branch line or delegate was closed (收掉: its worktree gone,
  // so it can't be resumed; only its record is left); null otherwise.
  // Absent from APIs before it.
  spawnClosedAt?: string | null;
  // Moved into Hestia from a tmux opened outside it (capability
  // `external_tmux`): which tmux server and session it came from. null
  // otherwise; absent from APIs before it.
  adoptedFrom?: { server: string; tmuxSession: string } | null;
  // What it is for (capability terminal_session, contract/terminal.ts):
  // 'terminal', made by 只開終端機, is a shell — no CLI is launched in it
  // and it has no conversations; set once, never changed. Absent from
  // APIs before it: read as 'conversation'.
  kind?: SessionKind;
  // A terminal session's: the program in its pane's foreground. null for
  // a conversation session; absent from APIs before it.
  terminal?: TerminalSessionInfo | null;
  // A conversation a CLI the user started in a terminal session became
  // (startReason 'terminal'), still running without Hestia's hook: its
  // agent state is read off the screen, and restarting it through Hestia
  // (POST /sessions/:id/restart-cli, capability terminal_cli_restart)
  // gives the full state. false otherwise; absent from APIs before it.
  restartForFullState?: boolean;
  launchProfile?: null | ({
    id: string; provider: Provider; runtimeId?: RuntimeId; source: ProfileSource; profileName?: string; delegate: ProfileSource;
    permissionMode?: PermissionMode;
  } & LaunchAccountFields);
};

/**
 * What the endpoints that predate contract v1 send: SessionDto plus fields
 * only PWAs cached before it read.
 */
export type LegacySessionDto = SessionDto & {
  /** @deprecated Contract v1: read `activity` / `turnPhase`. */
  status: LegacySessionStatus;
  /** @deprecated Use clearPending. */
  claudeClearPending: boolean;
  /**
   * @deprecated Contract v1: the active conversation's turns
   * come from GET /sessions/:id/conversations/:conversationId.
   */
  turns: Turn[];
};

/**
 * One session in a project's trash (GET /sessions/trash), with what the
 * trash lists it by: when it was deleted, and the last message of its
 * conversation (the active one's, else the latest one with any turns) cut
 * to TRASH_LAST_MESSAGE_CHARS characters; null when it has none.
 */
export type TrashedSessionDto = SessionDto & {
  deletedAt: string;
  lastMessage: { role: 'user' | 'assistant'; text: string; at: string | null } | null;
};

export const TRASH_LAST_MESSAGE_CHARS = 200;

/** GET /sessions/trash?projectId=: newest deletion first. */
export type TrashedSessionList = { sessions: TrashedSessionDto[] };

/**
 * GET /sessions/:id/events: that session's updates. `restored` (backends
 * with session_trash): the session was taken back out of the trash; a
 * client that doesn't know the type may treat it like `update`, or ignore it.
 */
export type SessionEvent =
  | { type: 'update'; session: LegacySessionDto }
  | { type: 'restored'; session: LegacySessionDto }
  // `discarded` (session_create_launch): a create-and-launch's session
  // dropped after its first launch was cancelled or failed, and why.
  // `trashed` (session_end): it went to the trash, not away for good.
  | { type: 'deleted'; discarded?: LaunchDiscard; trashed?: SessionTrashed };

/**
 * Why a session's tmux ended (capability session_end; DTO `endedBy`):
 * - 'exit': the session alone ended while its tmux server kept running —
 *   the shell in it exited (the user's own `exit`), or the session was
 *   killed by name from outside the app (tmux can't tell the two apart);
 * - 'lost': the tmux server itself was gone (a reboot, a kill-server, a crash);
 * - 'app': the app ended it (its close, or its delete).
 * What follows an end is the backend's (api/src/session-end/): a terminal
 * session that ended by 'exit' goes to the trash (the `deleted` event's
 * `trashed` says so); any other is kept, listed as ended.
 */
export type SessionEndedBy = 'exit' | 'lost' | 'app';

/** A session moved to the trash, on the `deleted` events (capability session_end): why its tmux ended, when known. */
export type SessionTrashed = { endedBy: SessionEndedBy | null };

/** Why a create-and-launch's session was discarded (capability session_create_launch). */
export type LaunchDiscard = { reason: 'cancelled' | 'failed'; message: string | null };

/**
 * GET /sessions/events: every session, for lists. The whole list first
 * (again after every reconnect), then each change. Contract v1 only, so it
 * sends the DTO without the deprecated fields.
 */
export type SessionListEvent =
  | { type: 'snapshot'; sessions: SessionDto[] }
  | { type: 'update'; session: SessionDto }
  // Backends with session_trash: taken back out of the trash. Unlike an
  // update, it lifts a deletion the client has seen; a client must ignore
  // an event type it doesn't know.
  | { type: 'restored'; session: SessionDto }
  // `trashed` (session_end): moved to the trash, and why its tmux ended.
  | { type: 'deleted'; sessionId: string; trashed?: SessionTrashed };
