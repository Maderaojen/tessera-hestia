import type { Provider, RuntimeId, RuntimeMeta } from './runtimes.js';
import type { ApiIdentity } from './identity.js';

/**
 * This contract's version. Bumped only on a breaking change to what it
 * declares; additions (a field, an endpoint, an error code, a capability)
 * keep it, and are announced through `capabilities` instead.
 */
export const CONTRACT_VERSION = 1;

/**
 * Optional API features a client may rely on only when listed. A client
 * must treat an unknown string as absent, and a backend without GET /meta
 * as having none of them.
 * - error_codes: failed calls answer `{ code, message }` (errors.ts);
 * - session_list_stream: GET /sessions/events;
 * - attachments: uploads answer with an attachment, turns and notes carry
 *   theirs (attachments.ts);
 * - interrupted_flag: an interrupted reply is marked `interrupted`;
 * - conversation_clear: POST /sessions/:id/clear starts a new conversation
 *   in the tmux (the app's /clear), for a runtime with the `clear`
 *   capability;
 * - model_switch: GET /sessions/:id/models and POST /sessions/:id/model,
 *   for a runtime with the `model_switch` capability (models.ts);
 * - session_close: POST /sessions/:id/close ends a tmux after its CLI
 *   exits, keeping the record (unlike DELETE);
 * - native_push: POST /push/subscriptions also takes
 *   `{ relay: { endpoint, credential }, hostId? }` and /push/subscriptions/remove
 *   `{ credential }`, for the iOS/Android app's notifications through its
 *   push relay;
 * - push_reminders: POST /push/subscriptions takes `reminders` (the
 *   reminder version the app shows) beside `relay`, and
 *   GET /push/notices/:id answers what a reminder was about
 *   (contract/push.ts PushContentMode); the legacy `reminders: 2`
 *   (PUSH_LEGACY_APP_FETCHES) is read as `appFetches` below;
 * - push_notice_keys: POST /push/subscriptions also takes `appFetches: true`
 *   beside `relay` (contract/push.ts RelaySubscribeRequest) and answers it
 *   with a notice key, which reads GET /push/notices/:id without a login
 *   (PUSH_NOTICE_KEY_HEADER). An app sends a host without it the legacy
 *   `reminders: 2` instead, and keeps no key when none comes back;
 * - push_notice_actions: POST /push/subscriptions also takes `appActs: true`
 *   beside `appFetches: true`, and answers it with an action key beside
 *   the notice key; a notice lists the `actions` it takes, and
 *   POST /push/notices/:id/actions answers it (allow, deny, a one-line
 *   reply) with that key (PUSH_ACTION_KEY_HEADER) or a login
 *   (contract/push.ts PushNoticeActionRequest);
 * - repo_view: a project's files and git, read-only — GET /projects/:id/repos
 *   and /projects/:id/repo/* (repo.ts);
 * - session_trash: DELETE /sessions/:id moves the session to its project's
 *   trash instead of dropping it; GET /sessions/trash, and
 *   POST /sessions/:id/restore and /sessions/:id/purge.
 * - usage_analytics: metadata-only local CLI history — GET
 *   /usage-analytics/facets, /summary, /days/:date and POST /refresh.
 * - delegation: handing work to another LLM in a tmux of its own —
 *   /delegations and its actions (approve, decline, deliver, accept,
 *   reject, stop), GET/PUT /delegation and /sessions/:id/delegation
 *   (delegation.ts).
 * - fork: branch lines — /forks (list, one, preview; opening and closing
 *   one take the user's login), sessions' `fork`, the conversation start
 *   reason 'fork' (fork.ts).
 * - filesystem_search: bounded recursive directory search — GET /fs/search (fs.ts).
 * - filesystem_search_ranked: GET /fs/search reads `query` as a path query
 *   (posix-path-picker's pathQuery: `/doc` is a folder whose name starts
 *   with doc, at any depth; space-separated terms all match), lists only
 *   the folders a term reaches the name of, best first, and skips
 *   dependency and cache folders unless named. Without it, `query` is a
 *   substring of the relative path and the order alphabetical.
 * - session_project_root: a session's workspace says which project root
 *   the git view reads its checkout under (SessionWorkspace.projectRoot),
 *   and the project's roots include its repos' other worktrees (ADR 0061).
 * - repo_worktrees: a repo's worktrees for the git view — GET
 *   /projects/:id/repo/worktrees (repo.ts RepoWorktreesResponse).
 * - delegation_origin: sessions' `delegation` — a delegate's session names
 *   its delegation and where that was started (sessions.ts
 *   SessionDelegationOrigin).
 * - session_timeline: conversations' `userMessagesCount`, the chat's 輪.
 * - account_login: account status `login` (when a login expires), and
 *   logging an account in again — POST /account-status/:accountId/login,
 *   POST /account-status/logins/:loginId/code, DELETE
 *   /account-status/logins/:loginId (login only;
 *   docs/reference/account-status.md).
 * - permission_modes: launch permission modes (permissions.ts) — GET/PUT
 *   /permission-modes and /sessions/:id/permission-modes, `permissionMode`
 *   on a launch, a handoff, a delegation and a branch line (login only),
 *   on conversations' launchProfile, and runtimes' `permissionModes`.
 * - session_files: the chat's file links — POST /sessions/:id/file-refs,
 *   GET /sessions/:id/files and /sessions/:id/files/raw (login only;
 *   session-files.ts); the error codes path_sensitive and
 *   unsupported_media; the project files view's tree entries' `sensitive`,
 *   and repo/file and repo/diff refusing those files (path_sensitive).
 * - composer_attachments: POST /sessions/:id/uploads takes any file up to
 *   UPLOAD_MAX_BYTES (an image as before; anything else an attachment of
 *   kind 'file', served as a download from GET
 *   /sessions/:id/uploads/:folder/:name); an upload's promptText is its
 *   path alone; POST /sessions/:id/messages takes `pastes`, and messages
 *   carry theirs (attachments.ts, sessions.ts UserMessage).
 * - handoff_relaunch: the launch guard (ADR 0030) — the session
 *   continuity's `failedHandoff`, handoffs' `deliveredAt`, `guard`,
 *   `relaunch` and `tried`, the event 'handoff_relaunched', POST
 *   /sessions/:id/continuity/handoff/relaunch and DELETE
 *   /sessions/:id/continuity/handoff/failed (continuity.ts); POST
 *   /delegations/:id/relaunch and /forks/:id/relaunch; a start's
 *   `deliveredAt` and `guard` (workspace.ts SpawnStartup).
 *
 * - process_images: a process item's detail lists its `images`, each
 *   fetched from GET /sessions/:id/conversations/:conversationId/turns/
 *   :index/process/items/:itemId/images/:image and the subagent
 *   equivalent (login only; process/images.ts); the error code
 *   process_image_not_found, and path_sensitive / unsupported_media for an
 *   image refused.
 * - push_preferences: each push subscription's notification level and
 *   long-task threshold — POST /push/subscriptions/preferences, the error
 *   code push_subscription_not_found (push.ts PushPreferences). A backend
 *   without it sends every notification to every subscription.
 * - push_presence: POST /push/presence — nothing is pushed about a session
 *   a screen reports showing (push.ts PushPresenceRequest).
 * - repo_status_numstat: GET /projects/:id/repo/status gives each file's
 *   lines added and removed on each side (repo.ts RepoFileChange
 *   stagedStat / unstagedStat, RepoStatus statsOmitted).
 * - repo_file_list: GET /projects/:id/repo/files lists the root's files for
 *   finding one by name (repo.ts RepoFileList).
 * - conversation_touched_files: GET /projects/:id/repo/touched?session=
 *   lists the files a conversation changed, from git in its own worktree
 *   or from its transcripts' edit tools (repo.ts RepoTouchedFiles); a
 *   session that isn't the project's answers not_found.
 * - repo_branch_lines: the history's delegations and branch lines — GET
 *   /projects/:id/repo/branch-lines (repo.ts RepoBranchLinesResponse), GET
 *   /projects/:id/repo/compare (RepoCompare), GET /projects/:id/repo/diff
 *   with mode=range (base, head, range), and GET /projects/:id/repo/log
 *   with branches= (only those local branches). Without it, the git view
 *   lists worktrees from its menu (repo_worktrees) as before.
 *
 * pane_history: a full-screen CLI's history in the terminal view (ADR 0055
 *   決策 3): POST /sessions/:id/pane/history collects it, and
 *   GET /sessions/:id/pane/stream then sends it above the screen, with
 *   `cliHistory` on each event. Without it, the view shows the screen.
 *
 * reply_draft: the reply being written, read off the CLI's screen before
 *   its transcript has it (replyDraft.ts): `draft` events on a session
 *   stream opened with `include=draft`. Without it, a reply shows once
 *   written.
 *
 * folder_access: whether the backend may read in the folders the host's
 *   system guards (folderAccess.ts): GET /folder-access, and POST
 *   /folder-access/show to bring the setting up on the host's screen.
 *
 * conversation_name: the `name` of POST /sessions/:id/launch names the
 *   conversation it starts, whatever its CLI (`name` on the conversation;
 *   the tmux's `alias` too while it has none), not only a CLI that takes
 *   one of its own (runtime capability launch_name). Without it, only such
 *   a CLI gets it.
 *
 * session_create_launch: POST /sessions takes `launch` ({ profileId,
 *   name?, permissionMode? }, as POST /sessions/:id/launch) and starts the
 *   CLI in the tmux it opens. Should that first launch be refused,
 *   cancelled or fail, the session is discarded, not trashed: its stream
 *   ends with `deleted` carrying `discarded`, and GET /sessions/:id answers
 *   404 launch_discarded for a while. The folder is remembered for the
 *   project only once the CLI is confirmed. Without it, a session is made
 *   first and launched in afterwards.
 *
 * send_queue: POST /sessions/:id/messages takes `queue: true`: a message
 *   sent before its CLI can take it (still starting, at a launch screen,
 *   or its conversation's first before the CLI's input box shows) is held
 *   by the host and typed once it can, no client needed meanwhile. The DTO carries it as `queuedSend`, its
 *   stage in `deliveryState` (`starting`, `waiting_answer`, `start_failed`
 *   with `reason`, `waiting_answer` with `waiting`; send-stages.ts); DELETE
 *   /sessions/:id/queued-send takes it back ({ session, text }); POST
 *   /sessions/:id/queued-send/force types one waiting at a screen the host
 *   can't read (`waiting: 'unknown_screen'`, 仍要送出) all the same — a host
 *   says that `waiting` only when it takes this. Without it, the client
 *   holds such a message itself and sends it once the CLI is up.
 *
 * kept_uploads: POST /uploads takes any file up to UPLOAD_MAX_BYTES, tied
 *   to no session (a session's uploads go once it is purged): an
 *   attachment under the folder `kept`, served from GET /uploads/kept/:file
 *   (an image) and /uploads/kept/:folder/:name (any other file, as a
 *   download), its promptText its path alone. What a ticket's 退回 shows
 *   with its reason goes there.
 *
 * session_inbox: POST /sessions takes `projectId: "inbox"`: a session in
 *   no project, its folder added to none (a folder outside every project
 *   needn't become one, docs/plans/files-and-start.md 設計 17). Its number
 *   follows the inbox's live sessions. Without it, the inbox is refused
 *   (404 project_not_found) and a session's folder joins or makes a project.
 *
 * terminal_session: POST /sessions takes `terminal: true` (只開終端機): a
 *   terminal session, a shell with no CLI (contract/terminal.ts). The DTO
 *   carries `kind` and `terminal` ({ command }); POST
 *   /sessions/:id/terminal/input types into its pane; launching or
 *   resuming a CLI in it is refused (409 terminal_session_no_cli). Without
 *   it, every session is a conversation session.
 *
 * terminal_cli_restart: a conversation a CLI the user started in a
 *   terminal session became, still running without Hestia's hook, says so
 *   (SessionDto `restartForFullState`); POST /sessions/:id/restart-cli
 *   ends that CLI between turns (409 cli_busy otherwise) and resumes the
 *   same conversation with Hestia's launch settings, as a switch to it
 *   (`conversationSwitch`). Without it, nothing is offered.
 *
 * terminal_cli_manual: a terminal session whose CLI began a conversation
 *   Hestia can't tell for sure says so (`terminal.cliUnresolved`); GET
 *   /sessions/:id/terminal/conversations lists what the CLI may hold
 *   (TerminalCliConversations) and POST
 *   /sessions/:id/terminal/become-conversation ({ providerSessionId })
 *   turns the session into the one picked, the way it turns by itself
 *   (200 with the session; 409 terminal_no_cli, terminal_conversation_unknown,
 *   terminal_conversation_empty, terminal_cli_conversation_failed — then it
 *   stays a terminal session). Without it, nothing is offered.
 *
 * session_end: the DTO says why an ended session's tmux ended (`endedBy`:
 *   'exit', 'lost', 'app'; SessionEndedBy). A terminal session whose own
 *   shell exits (its tmux server still running) goes to the trash by
 *   itself: its `deleted` events carry `trashed`. One whose tmux ended
 *   otherwise stays, and POST /sessions/:id/terminal/reopen opens a new
 *   shell for it in the same folder. Without it, an ended session only
 *   says it ended, and nothing follows by itself.
 *
 * exit_screen: a conversation whose CLI ended keeps the terminal as the
 *   CLI left it (ConversationSummary `exitScreenAt`); GET
 *   /sessions/:id/conversations/:conversationId/exit-screen returns it
 *   (ConversationExitScreen) to the user's own login only, 404
 *   exit_screen_not_found when none was kept. Without it, nothing is kept.
 *
 * install_identity: GET /meta carries `identity.installId`, made once per
 *   install (contract/identity.ts), and POST /identity/proof (no login)
 *   shows a device that this backend holds its login without the device
 *   sending its token. Without it, a backend can't say which install it
 *   is: the app keeps each way to it as its own entry.
 *
 * idempotency_keys: a non-GET request with an `Idempotency-Key` header
 *   sent again by the same login within 10 minutes gets the first one's
 *   answer instead of being done twice (contract/idempotency.ts); CORS
 *   allows the header. Without it, a client must not send the header.
 *
 * host_access: GET/PUT /host-access, 讓誰連進來 (contract/hostAccess.ts):
 *   whether the tailnet may reach this host. A request on a way it doesn't
 *   let in is answered 403 `host_access_denied` on every route. Without it,
 *   the backend lets in whatever reaches it.
 *
 * remote_control: GET/PUT /remote-control, 遠端控制 (contract/remoteControl.ts):
 *   whether devices other than this computer may control it. While it is
 *   off, a request from the tailnet or with a remote login is answered 403
 *   `remote_control_off` on every route, /auth/status too. GET/PUT
 *   /host-access and /device-invite's switch read and write the same
 *   setting, for apps from before it (to be taken out a release later).
 *
 * ssh_device_key: 連線方式 › 加上 (contract/sshAccess.ts): POST/DELETE
 *   /ssh-access/device-key, GET /ssh-access/device, PUT /ssh-access/outside —
 *   a device paired over another way adds an SSH way without a QR code.
 *
 * stream_mux: GET /streams carries every live stream of one client on one
 *   connection, each added with POST /streams/:connection and stopped with
 *   DELETE /streams/:connection/:stream (contract/streams.ts). Without it,
 *   the client opens each stream on its own connection.
 *
 * filesystem_marks: the folder listings' entries (GET /fs, GET
 *   /host-files/list) carry `marks` — a repo, a project's folder, sessions
 *   started there (contract/fs.ts FolderMarks) — and GET /fs/info?path=
 *   says one folder's branch, changes, worktrees, project and latest
 *   session (FolderInfo). Without it, no marks: the rows show as before.
 *
 * folder_shortcuts: GET /fs/shortcuts says the folders pinned on this host
 *   and those sessions ran in most (frecency; contract/fs.ts
 *   FolderShortcuts); POST /fs/pins pins (or moves) one, DELETE
 *   /fs/pins?path= unpins it. Without it, the app keeps its own recent
 *   folders on the device and offers no pins.
 *
 * repo_change_scopes: GET /projects/:id/repo/change-scopes says one
 *   conversation's changes by scope — each turn (from snapshots the host
 *   takes of the checkout as a turn starts), the whole conversation, and
 *   the branch against the default one (repo.ts RepoChangeScopes); each
 *   scope's files and diffs through /repo/compare and /repo/diff with
 *   range=direct. Without it, only the uncommitted changes (/repo/status).
 *
 * project_roots: a project has one root and related folders
 *   (projects.ts ProjectDto `root`, `links`, `rootCheck`; 2026-12-19): POST /projects takes `root` (an existing
 *   folder), POST /projects/:id/links and /links/remove add and take out a
 *   related folder, every write checked by the host (contract/folderCheck.ts);
 *   listings' marks carry `repo.branch`, `repoTop` and `childRepos` (fs.ts).
 *   Without it an app reads `paths` and adds folders with /paths.
 *
 * project_create_folder: POST /projects also takes a new folder for its
 *   root (`root.kind` 'new': made on the host, git init when asked).
 *
 * repo_file_history: GET /projects/:id/repo/file-history says one file's
 *   commits, across renames (repo.ts RepoFileHistoryPage), for the file
 *   card's 歷史. Without it, 歷史 opens the project's whole history.
 *
 * An optional module the backend loaded (ApiMeta `modules`) or an extension
 * adds capabilities of its own, named in its own contract (continuity's in
 * continuity.ts CONTINUITY_CAPABILITIES). recap (recap.ts
 * RECAP_CAPABILITIES, the recap module's): conversation recaps — GET/PUT
 * /recap/settings, GET /recap/profiles and /recap/models, GET
 * /sessions/:id/recaps and the recap routes under
 * /sessions/:id/conversations/:conversationId, and `recap` events on a
 * session stream opened with `include=recap`.
 */
export const API_CAPABILITIES = ['auth_sessions', 'error_codes', 'session_list_stream', 'attachments', 'interrupted_flag', 'conversation_clear', 'model_switch', 'session_close', 'native_push', 'repo_view', 'session_trash', 'usage_analytics', 'delegation', 'fork', 'filesystem_search', 'filesystem_search_ranked', 'repo_worktrees', 'launch_cancel', 'delegation_origin', 'session_timeline', 'account_login', 'permission_modes', 'turn_process', 'transcript_retention', 'session_files', 'composer_attachments', 'handoff_relaunch', 'process_images', 'push_preferences', 'push_presence', 'push_reminders', 'push_notice_keys', 'push_notice_actions', 'repo_status_numstat', 'repo_file_list', 'conversation_touched_files', 'repo_branch_lines', 'respond_type_only', 'pane_history', 'reply_draft', 'folder_access', 'conversation_name', 'session_create_launch', 'terminal_session', 'terminal_cli_conversation', 'terminal_cli_restart', 'terminal_cli_manual', 'session_project_root', 'session_end', 'assist', 'exit_screen', 'install_identity', 'idempotency_keys', 'host_access', 'stream_mux', 'remote_control', 'ssh_device_key', 'filesystem_marks', 'folder_shortcuts', 'repo_change_scopes', 'repo_file_history', 'session_inbox', 'turn_shell_output', 'delivery_state', 'send_queue', 'kept_uploads', 'project_roots', 'project_create_folder'] as const;
export type ApiCapability = (typeof API_CAPABILITIES)[number];

/** A way to start a CLI in a tmux: POST /sessions/:id/launch { profileId: id }. */
export type LaunchOption = {
  id: string;
  provider: Provider;
  runtimeId?: RuntimeId;
  label: string;
  // 'native': the CLI's own default account. Any other value is the opaque
  // id of the account source that has this account.
  source: 'native' | (string & {});
  // An account option's own name in its source (the part of its label
  // after the provider), for a client that already shows which CLI it belongs to.
  profileName?: string;
  // The quota account a CLI started this way would use (accounts/quota-account.ts's quotaAccountIdFor).
  quotaAccountId?: string | null;
  // The account it runs as: its id (opaque, the account-status id) and its
  // name in its source (`default` for the CLI's own). Absent from a backend
  // older than account sources.
  accountId?: string;
  accountName?: string;
};

/** GET /launch-profiles. */
export type LaunchOptionCatalog = {
  profiles: LaunchOption[];
  discoveredAt: string;
  // Whether every account source this backend has answered; `problems`
  // names those that should have and couldn't (a source not set up on
  // this host is not one), with the API's own text. Absent from a backend
  // older than account sources: read `janus` then.
  accountDiscovery?: { complete: boolean; problems: { source: string; code: string; message: string }[] };
  // For apps older than accountDiscovery (contract v1, until v2): another
  // source than the native one answered, and the first problem.
  janus: { available: boolean; error: null | { code: string; message: string } };
};

/**
 * GET /health, which needs no login: the backend is up — and which install
 * it is, by its command's name (`hestia`, `hestia-dev`), so the app can list
 * the installs an SSH server reaches before signing in to any. `name` is absent from a backend older
 * than that; a client names such a one by its port.
 */
export type ApiHealth = {
  ok: true;
  name?: string;
};

/** GET /meta: who this backend is and what it can do. */
/** What only some terminal multiplexers can do (ADR 0079), as ApiMeta `multiplexer` names it. */
export const MULTIPLEXER_CAPABILITIES = ['external_sessions', 'shell_context'] as const;
export type MultiplexerCapabilityName = (typeof MULTIPLEXER_CAPABILITIES)[number];

/** Which terminal multiplexer keeps this backend's sessions, and which of MULTIPLEXER_CAPABILITIES it has. */
export type MultiplexerMeta = { id: string; capabilities: MultiplexerCapabilityName[] };

export type ApiMeta = {
  // The backend's own version (its package version).
  apiVersion: string;
  contractVersion: number;
  // ApiCapability, plus those of the optional modules loaded (modules).
  // A client treats one it doesn't know as absent.
  capabilities: string[];
  // The optional modules this backend loaded (api/modules/*), by id.
  // Absent from a backend older than modules.
  modules?: string[];
  // Every runtime this backend can drive, in presentation order.
  runtimes: RuntimeMeta[];
  // The native launch options (the CLIs' own accounts), which don't depend on discovery:
  // what a client can still offer when GET /launch-profiles fails.
  nativeLaunchOptions: LaunchOption[];
  // Which install this is (install_identity; contract/identity.ts).
  // Absent from a backend older than it.
  identity?: ApiIdentity;
  // Where other devices reach this install now (HESTIA_PUBLIC_URL), for a
  // device to keep beside the way it came in by: the address can move, and
  // the device follows once the new one proves it is this install
  // (contract/identity.ts). Empty when it has none; absent from an older backend.
  addresses?: string[];
  // The terminal multiplexer (ADR 0079). Absent from a backend older than it.
  multiplexer?: MultiplexerMeta;
};
