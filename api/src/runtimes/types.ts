import type { LaunchProfileSnapshot, Provider } from '../records/types.js';
import type { TranscriptAdapter } from '../providers/types.js';
import type { AccountLoginProtocol, AccountRef, AccountStatus } from '../account-readers/types.js';
import type { RuntimeId } from '../contract/runtimes.js';
import type { ModelOption } from '../contract/models.js';
import type { PermissionMode, PermissionModeUnavailableReason } from '../contract/permissions.js';
import type { LaunchScreenSpec } from './launch-screen.js';
import type { EditKey, ScrollKey } from '../multiplexer/index.js';

export type { RuntimeId };

export type RuntimeExitPlan =
  | { status: 'supported'; kind: 'text'; text: '/exit' }
  | { status: 'supported'; kind: 'control'; key: 'C-c' }
  | { status: 'unsupported' }
  | { status: 'unknown'; reason: string };

export type ProcessIdentity = { commands: string[]; wrappers: string[] };

export type LaunchPlan = {
  argv: string[];
  // The update check's `args` must be left out (Codex: any -c forces it off
  // the shared daemon); the update menu is then answered at start-up.
  omitUpdateCheckArgs?: true;
  // Known up front only when the CLI lets us pin the session id at launch
  // (Claude's `--session-id <uuid>`). null means it has to be observed after
  // startup (see RuntimeIdentityCapability).
  providerSessionId: string | null;
};

export type LaunchOpts = {
  // Display name shown in the CLI's own UI (prompt box, /resume picker,
  // terminal title for Claude). Purely cosmetic — never used to locate the
  // transcript, since not every runtime supports it.
  name?: string;
};

/**
 * One read-only look at a running CLI process for its session identity.
 * Only `resolved` may be bound. `pending` is the normal "not visible yet";
 * `ambiguous` means conflicting evidence; `unobservable` means the evidence
 * this runtime relies on is absent where it should be — worth surfacing if
 * it persists (e.g. Codex attached to a shared daemon holds no thread lock).
 */
export type IdentityObservation =
  | { status: 'resolved'; providerSessionId: string; evidence: string }
  | { status: 'pending' | 'ambiguous' | 'unobservable'; reason: string };

/** How a runtime's session identity becomes known (spec: IdentityPlan). */
export type RuntimeIdentityCapability =
  | { kind: 'pinned_at_launch' }
  | {
    kind: 'observed_after_start';
    // startedAt: when the segment being bound began; its conversation cannot
    // be older than that.
    // expected: the conversation a resume asked for, when there is one.
    observe(input: { pid: number; profile: LaunchProfileSnapshot; startedAt: string; expected?: string }): Promise<IdentityObservation>;
    // The CLI holds a resumed conversation from its start, while its
    // start-up screens (trust) are still up: holding it doesn't mean it is
    // at its box (Agy 1.5.3). A resume then counts only once no start-up
    // screen is on the pane (sync/resumeIdentity.ts).
    holdsBeforeLaunchScreens?: true;
  }
  | { kind: 'unsupported' };

/** An answer to a CLI's start-up prompt the app can give on the user's behalf. */
export type StartupChoice = 'trust' | 'decline';

/**
 * A menu read off the pane: the option under the cursor (null when it
 * can't be placed on exactly one) and the options in screen order.
 */
export type MenuReading<C extends string> = { selected: C | null; options: C[] };

/** The answers of a CLI's "update available" menu (Codex 0.163.0). */
export type UpdateChoice = 'update' | 'skip' | 'skip_version';

/** How the launch catalog offers a native launch (the CLI's own default account) of this runtime. */
export type NativeProfileSpec = {
  // Key of this runtime's entry in launch-profiles.json's `native` map, and
  // the `native:<key>` profile id. The three pre-runtime keys are product
  // provider names, kept as they are stored.
  configKey: string;
  // A function when it is worded in the interface language (i18n), read
  // each time a profile list is made.
  label: string | (() => string);
  defaultExecutable: string;
};

/**
 * How to run a provider's CLI as an account of an account source
 * (accounts/): the argv prefix the CLI's own arguments follow, what it
 * sets and what must not leak in from the parent's environment.
 */
export type AccountCommand = { argv: string[]; env: Record<string, string>; unsetEnv: string[] };

/**
 * A runtime whose CLI can run as an account kept in a home of its own
 * (an account source's, accounts/): where under that home it keeps its
 * conversations.
 */
export type AccountHomeSupport = {
  conversationSubdir: string;
};

/**
 * Usage/limit status of this CLI's accounts (account-status/). Absent means
 * no source is known: the account is listed as unsupported.
 */
export type AccountStatusSupport = {
  probe(account: AccountRef): Promise<AccountStatus>;
  // Variables that must not leak into a probe of the CLI's own default
  // (native) account, e.g. a parent CLAUDE_CONFIG_DIR.
  nativeUnsetEnv?: string[];
  // When the account's login runs out (ms since epoch), or null when it
  // can't be told. Absent: the provider has no such reading (status
  // `login: null`).
  readLoginExpiry?(account: AccountRef): Promise<number | null>;
  // Logging the account in again from the app. Absent: unsupported.
  login?: AccountLoginProtocol;
};

/**
 * Whether the app may reopen one of this runtime's recorded conversations:
 * recover it in a dead tmux, or switch back to it. `in_place`: buildResume
 * starts the CLI on that same conversation and the CLI keeps writing the
 * transcript file it was bound to, so the segment is reopened as it was
 * (its turns stay; later ones are appended). Anything else is unsupported
 * until verified, with the reason why. A runtime whose identity is
 * observed after start must also prove, before the resume counts, that the
 * process holds the resumed conversation (sync/resumeIdentity.ts).
 */
export type ResumeCapability =
  | { kind: 'in_place' }
  | { kind: 'unsupported'; reason: string };

/** The keys a model switch may press in a running CLI's pane. */
export type ModelTerminal = {
  capture(): Promise<string>;
  // Types text and submits it (Enter), as a message would be.
  submit(text: string): Promise<void>;
  // Types text without submitting it, e.g. a menu's option number.
  type(text: string): Promise<void>;
  sendKey(key: 'Escape'): Promise<void>;
  sleep?(ms: number): Promise<void>;
};

/**
 * How a switch ended. `switched`: the CLI confirmed it, under `label`.
 * `rejected`: the CLI refused (e.g. a model the account can't use), or the
 * model wasn't on its menu; nothing changed. `unsure`: no confirmation was
 * seen; the user should look at the terminal.
 */
export type ModelSwitchResult =
  | { status: 'switched'; label: string; effort: string | null }
  | { status: 'rejected'; message: string }
  | { status: 'unsure'; message: string };

/**
 * Listing and switching a running CLI's model, from inside the CLI itself,
 * so a switch also becomes that account's default for new sessions.
 */
export type ModelSupport = {
  // 'account': asked the CLI what this account can use; 'builtin': a fixed
  // list the CLI accepts by name.
  source: 'account' | 'builtin';
  // `account`: a source's account's command (runtimes/model-switch.ts profileCommand).
  list(profile: LaunchProfileSnapshot, account?: AccountCommand | null): Promise<ModelOption[]>;
  // Only called on an idle CLI; `effort` is one of option.efforts, or null
  // when it has none.
  switchModel(terminal: ModelTerminal, option: ModelOption, effort: string | null): Promise<ModelSwitchResult>;
};

/** A launch option's home a pane's CLI may be running on. */
export type OutsideHome = { profileId: string; home: string; conversationRoot: string };

/** A conversation an outside pane may be running: its transcript and the launch option it was found under. */
export type OutsideConversationRef = { providerSessionId: string; file: string; profileId: string };

/**
 * Which conversation a CLI running in a tmux Hestia didn't open holds.
 * `resolved`: read from the CLI's own record of that very process (its
 * folder `cwd`); `heldBy: 'daemon'` when the CLI's shared background
 * server holds it, not the process (Codex's app-server daemon).
 * `candidates`: only guessed from the folder's recent transcripts, newest
 * first, for the user to pick from; empty when none. `notStarted`: the
 * CLI's own record says that process holds no conversation yet (nothing
 * sent to it): there is nothing to pick, the candidates are older ones.
 */
export type OutsideIdentity =
  | { status: 'resolved'; conversation: OutsideConversationRef; cwd: string; evidence: string; heldBy?: 'daemon' }
  | { status: 'candidates'; candidates: OutsideConversationRef[]; reason: string; notStarted?: true };

/**
 * Who else holds a conversation open besides the pane's own CLI. `none`:
 * nobody. `daemon`: the CLI's own shared background server (Codex's
 * app-server daemon), which can carry the conversation on (resumeLaunch
 * `daemon`). `other`: another process. null: it can't be told.
 */
export type OutsideHolder = 'none' | 'daemon' | 'other' | null;

/** An answer to a CLI's question on exit while background work runs. */
export type ExitConfirmChoice = 'stop' | 'background' | 'stay';

/**
 * That question read off the pane: its options with the digit that picks
 * each, the one under the cursor, and the work that would stop. Anything
 * on it this build doesn't know is `unrecognised`, and is only ever left
 * with the cancel key.
 */
export type ExitConfirmReading =
  | { kind: 'recognised'; options: { choice: ExitConfirmChoice; number: number }[]; selected: ExitConfirmChoice | null; items: string[] }
  | { kind: 'unrecognised' };

/** How the old CLI is ended for a move: its verified exit typed or pressed, or the user ends it. */
export type MoveInExit = { by: 'text'; text: string } | { by: 'key'; key: 'C-c' } | { by: 'user' };

/**
 * How one CLI's pane moves in from a tmux outside Hestia
 * (external-tmux/): the move itself only calls
 * these. Version-verified like the rest (cli-version-alignment.md).
 * `open_here_only`: its conversations can't be continued yet, so such a
 * pane only offers a new session in its folder — adding resume later is a
 * change to this strategy alone.
 */
export type MoveInStrategy =
  | { kind: 'open_here_only'; reason: string }
  | {
    kind: 'resume';
    // The CLI versions the conversation evidence was verified on; a pane
    // on another version, or whose version can't be told, gets the
    // candidate list (the CLI's own answer first) instead of a sure one.
    supportedVersions: { from: string; through: string };
    // Which conversation the pane's CLI process holds, with how sure (resolved
    // or candidates), and its version when that can be told.
    findConversation(input: { pid: number; paneId: string; cwd: string; args: string; homes: OutsideHome[] }): Promise<OutsideIdentity & { version: string | null }>;
    // Whether the CLI's input box holds no typed text (dim placeholders and
    // suggestions don't count), from a capture with attributes; null when
    // no input box can be read.
    inputEmpty(ansiPane: string): boolean | null;
    // How to end the old CLI given what its screen shows: only at an idle,
    // empty input box is anything sent; otherwise the user ends it.
    exitPlan(activity: 'ready' | 'input' | 'replying' | 'waiting' | 'unknown'): MoveInExit;
    // Background work the old CLI runs that its exit would stop (its own
    // shells or agents); null when there is none it can tell of. `count`
    // when the CLI says how many.
    backgroundWork?(input: { pid: number; homes: OutsideHome[]; paneText: string }): Promise<{ count: number | null } | null>;
    // What else holds the conversation (exceptPid: the pane's own CLI), and
    // how long a move waits for that holder to let go. A holder resumeLaunch
    // goes through (the daemon) needn't let go.
    releaseCheck: {
      timeoutMs: number;
      holder(input: { providerSessionId: string; homes: OutsideHome[]; exceptPid?: number }): Promise<OutsideHolder>;
    };
    // How Hestia's resume starts given that holder: on its own (`embedded`)
    // or through the CLI's shared background server (`daemon`).
    resumeLaunch(holder: OutsideHolder): ResumeAttach;
  };

/** How a resume attaches: the CLI on its own, or through its shared background server. */
export type ResumeAttach = 'embedded' | 'daemon';

/**
 * Everything specific to running one CLI: its transcript format (the
 * TranscriptAdapter part) plus launch/resume argv, process identity, exit,
 * session identity and native locations. Shared orchestration (routes,
 * polling, registry) reaches CLI behavior only through this contract.
 * Which CLI version each behavior was last verified against is tracked in
 * docs/reference/cli-version-alignment.md.
 */
/** RuntimeDriver.replyDraft: the text block the CLI is writing, as its screen shows it (rendered, not markdown). `partial`: its first rows are off the screen's top. */
export type ReplyDraftReading = { text: string; partial: boolean };

/** RuntimeDriver.paneScroll: the CLI's own keys and how its screen shows where it is (sync/paneScroll.ts pages its history with them). */
export type PaneScrollSupport = {
  keys: { up: ScrollKey; bottom: ScrollKey };
  /** The CLI's input box is on screen: no menu or question is taking the keys (a scroll key would move its selection). */
  showsInputBox(paneText: string): boolean;
  /** The CLI is working: its view is still changing, so its pages wouldn't line up. */
  showsBusy(paneText: string): boolean;
  /** The view is scrolled back from the bottom, by anyone (the app, or someone attached to the tmux). */
  scrolledBack(paneText: string): boolean;
  /**
   * The rows of one capture (plain lines) that are conversation, [start,
   * end): at the bottom, at the very top, or scrolled back in between.
   * Rows the CLI pins or draws over (its hint, a pinned prompt) are left
   * out. Null when the capture isn't such a page (no input box, or not
   * scrolled the way `where` says).
   */
  historyRows(lines: readonly string[], where: 'bottom' | 'scrolled' | 'top'): { start: number; end: number } | null;
  /** Rows one up key moves the view, for this many rows above the input box: a tie-break when pages are lined up. */
  stepRows(rowsAboveBox: number): number;
};

/**
 * What RuntimeDriver.relocateConversations is told: a folder moved
 * (`move`, `relink`: everything of `from` and below goes to `to`), or a
 * reroot (its runtime's conversation ids that now start at `to` instead
 * of `from`; docs/plans/project-roots.md B4).
 */
export type RelocateConversationsMove = { mode?: 'move' | 'relink' | 'reroot'; from: string; to: string; conversationIds?: readonly string[] };

export type RuntimeDriver = TranscriptAdapter & {
  runtimeId: RuntimeId;
  provider: Provider;
  /** Name shown to the user for this CLI (e.g. in notifications, and GET /meta). */
  label: string;
  nativeProfile: NativeProfileSpec;
  accountHome?: AccountHomeSupport;
  accountStatus?: AccountStatusSupport;
  processIdentity: ProcessIdentity;
  buildLaunch(cwd: string, opts?: LaunchOpts): LaunchPlan;
  /** buildLaunch uses `opts.name` (runtime capability launch_name). */
  launchName?: true;
  // `cwd`: the session's folder, which the conversation was recorded in.
  // `attach`: through the CLI's shared background server (moveIn resumeLaunch `daemon`).
  buildResume?(providerSessionId: string, cwd: string, opts?: { attach?: ResumeAttach }): LaunchPlan;
  resume: ResumeCapability;
  /**
   * Starting a new conversation that carries a recorded one's memory, in
   * another folder (a branch line, ADR 0023 決策 3): the recorded one is
   * left as it is. Absent means unsupported (a branch line then gets a
   * brief instead). Verified per version in cli-version-alignment.md.
   */
  fork?: { buildFork(fromProviderSessionId: string, cwd: string): LaunchPlan };
  buildExitPlan(): RuntimeExitPlan;
  // A version-verified key that interrupts an in-flight reply without
  // exiting, so a following exit lands at an idle prompt. Absent means
  // unverified: callers must not assume Claude's interrupt policy.
  interruptReply?: 'Escape';
  /**
   * How long this CLI's input box needs between typed text and the Enter
   * that submits it. Absent means unmeasured: the shared default delay in
   * tmux.submitText applies (see sync/input.ts).
   */
  submitDelayMs?: number;
  /**
   * How a message reaches the input box. `paste`: as one bracketed paste,
   * for a CLI that loses characters or the submitting Enter when long text
   * is typed key by key. Slash commands are still typed (sync/input.ts).
   * Absent means typed.
   */
  textInput?: 'paste';
  /**
   * A message ending in an `@word` leaves this CLI's own file list open,
   * and the Enter that should send it picks a file instead: the message
   * stays in the input box, unsent. A space after it closes the list
   * (sync/input.ts). Verified per version in cli-version-alignment.md.
   */
  closesTrailingMention?: true;
  identity: RuntimeIdentityCapability;
  /**
   * The screens this CLI may show between its launch and its input box,
   * in the order they are told apart (ADR 0046, launch-screen.ts): its
   * workspace-trust menu, update screens, sign-in, first-run setup, …, and
   * the ones only kept away by a launch flag. Each is version-verified
   * against captures (test/fixtures/launch-screens/<runtime>/). Absent:
   * none known.
   */
  launchScreens?: readonly LaunchScreenSpec[];
  /** Where a native launch of this runtime keeps its data. */
  nativeLocations(): { home: string; conversationRoot: string };
  /**
   * Its conversations kept by folder, moved after a folder moved
   * (capability relocate_conversations): in
   * one account's `conversationRoot`, those of the folder `move.from` (or
   * below it), to `move.to`; how many (`write` false only counts).
   * Absent: the CLI keeps them by something else than the folder (Codex:
   * by date), nothing to move.
   */
  relocateConversations?(move: RelocateConversationsMove, conversationRoot: string, write: boolean): Promise<number>;
  /**
   * Its memory kept by folder, copied after a project took another folder
   * as its root (a reroot, Q-T1559): in one account's `conversationRoot`,
   * `from`'s copied to `to`'s, `from`'s kept; how many notes (`write` false
   * only counts). Absent: no memory kept by folder.
   */
  copyMemory?(from: string, to: string, conversationRoot: string, write: boolean): Promise<number>;
  /** Environment a native launch must set for the CLI to use the snapshot's home. */
  nativeLaunchEnv?(profile: Pick<LaunchProfileSnapshot, 'home'>): Record<string, string>;
  /** Environment every launch of this runtime sets, native or as a source's account. */
  launchEnv?: Record<string, string>;
  /**
   * How every launch (fresh, resume, fork; native or a source's account) turns
   * off the CLI's own update check or self-update (ADR 0030): a CLI that
   * updates itself while in use runs an unverified version next, and one
   * that asks first puts a menu where the app types its first message.
   * `args` go right after the CLI's own subcommand, with the permission
   * mode's flags; `env` is set like launchEnv. Verified per version in
   * cli-version-alignment.md. Absent: no verified way (未處理).
   */
  updateCheckOff?: { args?: readonly string[]; env?: Readonly<Record<string, string>> };
  /**
   * Whether the pane ends with this CLI's own input box, ready for a
   * message: not a menu, not busy, not a shell. Version-verified against
   * captures (test/fixtures/launch-screens/<runtime>/). The first message
   * after a launch is typed only once this says so (ADR 0030, 0046). Absent: unverified,
   * and callers keep to the transcript-only checks.
   */
  readInputReady?(paneText: string): boolean;
  /**
   * The question the CLI asks on exit while background work runs (Claude
   * Code's "Background work is running"), and the key that leaves it without
   * exiting. Absent: none known. Every flow that asks the CLI to exit may
   * meet it (claude-exit-menu.ts).
   */
  exitConfirm?: { read(paneText: string): ExitConfirmReading | null; cancelKey: 'Escape' };
  /** Moving a pane of this CLI in from a tmux outside Hestia. Absent: open-here only. */
  moveIn?: MoveInStrategy;
  /**
   * Scrolling the CLI's own full-screen view back (ADR 0055 決策 3,
   * pane-scroll.ts): tmux keeps no history of it. Version-verified against
   * captures (test/fixtures/pane-scroll/<runtime>/). Absent: unverified, and
   * the terminal view only scrolls what tmux captured.
   */
  paneScroll?: PaneScrollSupport;
  /**
   * The reply being written, read off a plain capture while a turn is
   * replying (sync/replyDraft.ts): the CLI writes a text block to its
   * transcript only once it is done. Null when the screen shows none (a
   * tool, a question, done). Version-verified (runtimes/claude-draft.ts).
   * Absent: no preview.
   */
  replyDraft?(paneText: string): ReplyDraftReading | null;
  /**
   * Reading and emptying the CLI's own input box (sync/inputBox.ts), from a
   * capture with attributes: before the app types a message into it, and
   * after a send the CLI took back (sync/cancelledSend.ts). `read`: what is
   * typed there ('' for nothing, null when the box isn't on screen).
   * `holdsCancelled`: whether that is `text` as the CLI puts back a send it
   * cancelled. `clearKeys`: keys that empty a box holding `text`, harmless
   * on an empty one. Version-verified (providers/claude-input-box.ts).
   * Absent: the box isn't read, and the app types as before.
   */
  inputBox?: {
    read(ansiPane: string): string | null;
    holdsCancelled(box: string, text: string): boolean;
    clearKeys(text: string): readonly EditKey[];
  };
  /** Version-verified model listing and switching. Absent means unsupported. */
  models?: ModelSupport;
  /**
   * The CLI arguments that start it in a launch permission mode other than
   * cli_default (contract/permissions.ts), placed right after its own
   * subcommand on every launch, resume and fork. null: no verified flags
   * for that mode. Absent: no mode but cli_default.
   */
  permissionArgs?(mode: Exclude<PermissionMode, 'cli_default'>): string[] | null;
  /**
   * Arguments of a native profile that already decide permissions (a flag
   * or `--flag=value`); a launch in any mode but cli_default refuses them
   * rather than pass two. `yoloOnly` ones conflict only with yolo.
   */
  permissionConflicts?: { always: readonly string[]; yoloOnly?: readonly string[] };
  /**
   * The flag that takes a JSON of settings for this one launch, layered
   * over the account's own (Claude Code's `--settings`): where what a module
   * adds to a launch goes (launch-settings.ts). Absent: it adds nothing.
   */
  settingsFlag?: string;
  /**
   * Why a mode it has flags for can't be used on this host right now, or
   * null. Absent: every mode with flags can be.
   */
  permissionModeUnavailable?(mode: Exclude<PermissionMode, 'cli_default'>): PermissionModeUnavailableReason | null;
};

/**
 * The runtime a record from before runtimes existed was run by. Gemini's was
 * the Gemini CLI, which is gone (ADR 0053): such a record is left unknown.
 */
export function runtimeForProvider(provider: Provider): RuntimeId {
  switch (provider) {
    case 'claude': return 'claude-code';
    case 'codex': return 'codex-cli';
    case 'gemini': return 'legacy-unknown';
  }
}

/**
 * Native profile args come first. A bare `--flag` the runtime's plan adds is
 * dropped when the profile already passes it: Codex rejects `--no-daemon`
 * twice. A flag followed by a value is always kept.
 */
export function nativeLaunchArgs(profileArgs: readonly string[], planArgs: readonly string[]): string[] {
  const kept = planArgs.filter((arg, index) => !(arg.startsWith('--') && profileArgs.includes(arg)
    && (index + 1 >= planArgs.length || planArgs[index + 1]!.startsWith('-'))));
  return [...profileArgs, ...kept];
}
