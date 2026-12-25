// How the API says a call failed: `{ code, message }` with the HTTP status.
// `code` is what a client branches on and shows its own (localized) text
// for; `message` is the API's own wording, for logs and as the text of last
// resort when a client doesn't know the code (a newer backend). `params`
// carries the values a code's text needs.
//
// Codes are only ever added: a client must handle a code it doesn't know
// (show `message`), and a code's meaning never changes once published.

export const ERROR_CODES = [
  // Any route.
  'invalid_request',
  'provider_operation_failed',
  'not_found',
  'not_authenticated',
  'internal_error',
  'host_not_allowed',
  // 讓誰連進來 doesn't let in the way the request came by (capability host_access; contract/hostAccess.ts).
  'host_access_denied',
  // 讓誰連進來 could not be written.
  'host_access_unwritable',
  // 遠端控制 is off: a request from the tailnet, or with a remote login (capability remote_control; contract/remoteControl.ts).
  'remote_control_off',
  // 遠端控制 could not be written.
  'remote_control_unwritable',
  // 連線方式 › 加上 (capability ssh_device_key; contract/sshAccess.ts): only a
  // device paired from elsewhere adds an SSH way (this computer needs none);
  // SSH here can't take a key (`reason`: SshUnavailableReason, `command`:
  // the command that says why); the device's key is already in
  // authorized_keys in a form Hestia didn't write (left alone); the file
  // couldn't be written (`chmod`: the command that fixes its permissions,
  // when that is why); an address from outside that doesn't read as one.
  'ssh_needs_remote_login',
  'ssh_unavailable',
  'ssh_key_conflict',
  'ssh_key_unwritable',
  'invalid_ssh_address',
  // The body is over its route's limit; `limit` is that limit ("5 MB").
  'request_too_large',
  // A write in front of the login with a body that isn't JSON (http/jsonBody.ts).
  'json_required',
  // Logging in.
  'too_many_attempts',
  'credentials_required',
  'invalid_credentials',
  // Pairing a device by QR code (POST /auth/pair).
  'invalid_pairing_code',
  // The directory browser.
  'path_not_found',
  'path_not_a_directory',
  'path_forbidden',
  // The host is asking the person at it whether the backend may read this
  // folder (macos.tcc.prompt-blocks); `folder` is the folder it asks about.
  'path_permission_pending',
  // A folder pinned past FOLDER_PINS_MAX (POST /fs/pins, capability folder_shortcuts; `limit`).
  'folder_pins_full',
  // A session or file pinned past PINS_MAX (POST /pins/:kind, capability pins; `limit`).
  'pins_full',
  // Projects.
  'project_not_found',
  'inbox_rename_forbidden',
  'inbox_delete_forbidden',
  'project_has_sessions',
  'folder_not_found',
  // A project's root and related folders (capability project_roots;
  // contract/folderCheck.ts): the folder is another project's root
  // (`projectId`, `name`); it is the project's root already; it is the
  // project's root, or one of its related folders, so it can't be added
  // as a related folder.
  'project_root_taken',
  'project_root_same',
  'project_link_is_root',
  'project_link_exists',
  // Sessions and what is sent to their CLI.
  'conversation_not_found',
  'subagent_not_found',
  // A turn's process (capability turn_process).
  'turn_not_found',
  'transcript_missing',
  'process_unsupported',
  'process_item_not_found',
  // A process item's image (capability process_images): no such image, or
  // its file is gone, isn't an image the app shows, or is too large.
  'process_image_not_found',
  'exit_screen_not_found',
  // Calling another session (extensions/session-mention): the one named isn't
  // there, is the sender itself, the message is over its limit (`limit`), or
  // the two have passed messages back and forth too often (`limit`).
  'relay_target_not_found',
  'relay_same_session',
  'relay_too_long',
  'relay_limit',
  // Transcript retention (capability transcript_retention).
  'retention_file_unreadable',
  'retention_changed',
  'session_dead',
  'pane_gone',
  // Collecting a full-screen CLI's history (POST /sessions/:id/pane/history,
  // capability pane_history), details.reason: `busy` (working, or a menu or
  // a question instead of its input box), `scrolled_back` (scrolled from
  // someone's own terminal), `unsupported` (no verified paging, or not in
  // its full-screen view).
  'pane_history_unavailable',
  'no_active_conversation',
  'no_running_cli',
  // Terminal sessions (capability terminal_session, contract/terminal.ts):
  // terminal input sent to a session that isn't one (a conversation's CLI
  // takes /respond and /messages), and a CLI launched or resumed in one
  // (its kind doesn't change).
  'not_terminal_session',
  'terminal_session_no_cli',
  // Reopening a terminal session (POST /sessions/:id/terminal/reopen,
  // capability session_end) whose tmux still runs.
  'terminal_not_ended',
  // A terminal session's CLI turned into the conversation the user picked
  // (POST /sessions/:id/terminal/become-conversation, capability
  // terminal_cli_manual): its foreground isn't a CLI whose conversations
  // can be continued, the pick isn't one it may hold, nothing was sent in
  // it yet, or the turn failed (the session stays a terminal session).
  'terminal_no_cli',
  'terminal_conversation_unknown',
  'terminal_conversation_empty',
  'terminal_cli_conversation_failed',
  // Restarting a CLI started in a terminal session for its full state
  // (POST /sessions/:id/restart-cli, capability terminal_cli_restart): not
  // offered for this session now (busy is cli_busy).
  'restart_not_offered',
  'startup_prompt_pending',
  'no_startup_prompt',
  'startup_prompt_unconfirmed',
  // The first message of a just-started conversation, held back: the pane
  // shows neither the CLI's input box nor a screen it knows (ADR 0046 決策
  // 5). Sent again with `force: true`, it goes in anyway.
  'launch_screen_unknown',
  // A prompt the CLI is waiting on (a permission or a question) holds the
  // send; answering it failed, or it is no longer on screen.
  'interaction_pending',
  // The CLI's input box holds text typed in the terminal (not a send of the
  // app's that the CLI took back, which is emptied first): what the app
  // would type would join it, so nothing is typed (sync/cancelledSend.ts).
  'input_box_has_text',
  'no_interaction',
  'interaction_changed',
  'interaction_answer_invalid',
  'interaction_unconfirmed',
  'clear_in_progress',
  'nothing_to_resume',
  'upload_rejected',
  'upload_too_large',
  'upload_busy',
  'upload_quota_exceeded',
  // Notification preferences (capability push_preferences): no
  // subscription by that endpoint or credential on this host.
  'push_subscription_not_found',
  // A reminder's notice (capability push_reminders) that has lapsed.
  'push_notice_not_found',
  // A notice key (contract/push.ts PUSH_NOTICE_KEY_HEADER) this host
  // didn't issue, or whose subscription is gone.
  'push_notice_key_invalid',
  // Answering a notice from the notification (capability
  // push_notice_actions; contract/push.ts PushNoticeActionRequest): an
  // action key this host doesn't hold; an action the notice doesn't take;
  // the CLI no longer waits on it; it was answered already by another tap;
  // the answer couldn't be confirmed on the CLI's screen.
  'push_action_key_invalid',
  'push_notice_action_unavailable',
  'push_notice_resolved',
  'push_notice_answered',
  'push_notice_action_unconfirmed',
  // Launching a CLI.
  'launch_profile_invalid',
  'launch_profile_unavailable',
  'launch_unconfirmed',
  'cli_already_running',
  'runtime_unrecognized',
  'launch_config_incomplete',
  'launch_delivery_uncertain',
  'launch_cli_not_found',
  'no_launch_to_cancel',
  // A message held on the host until its CLI can take it (capability
  // send_queue; docs/specs/message-life.md): another one, with other
  // words, waits already; there is none to take back.
  'send_already_queued',
  'no_queued_send',
  // GET /sessions/:id of a create-and-launch's session discarded after its
  // first launch was cancelled or failed (capability session_create_launch;
  // params.reason 'cancelled' | 'failed', params.message why, when known).
  'launch_discarded',
  // A launch permission mode (permissions.ts) the runtime has no verified
  // flags for; or a native profile whose own args already set permissions,
  // so a mode would double them up.
  'permission_mode_unsupported',
  'permission_mode_conflict',
  // A mode the runtime has flags for but this host can't use now (Codex's
  // auto where its sandbox can't start).
  'permission_mode_unavailable',
  // /clear (exit and relaunch in the same tmux).
  'clear_profile_missing',
  'clear_exit_unverified',
  'clear_interrupt_unverified',
  'clear_config_incomplete',
  'clear_state_changed',
  'clear_exit_delivery_uncertain',
  'no_clear_awaiting_force',
  'clear_changed',
  'no_clear_to_cancel',
  // Recovering a dead tmux's conversation.
  'recovery_params_forbidden',
  'not_recoverable',
  'recovery_record_incomplete',
  'resume_profile_unavailable',
  // The conversation's account came from an account source this backend
  // no longer has (its extension was taken out): launch another account.
  'account_source_unavailable',
  'resume_transcript_missing',
  'recovery_tmux_conflict',
  'recovery_state_changed',
  'recovery_tmux_failed',
  'recovery_tmux_changed',
  'recovery_unconfirmed',
  // The session's working directory is gone, so its tmux can't be reopened there.
  'recovery_cwd_missing',
  // Switching back to an earlier conversation.
  'transition_in_progress',
  'resume_unsupported',
  'resume_profile_missing',
  'resume_transcript_unverified',
  // The CLI never got as far as a conversation (no transcript, nothing
  // said): nothing to continue. params.stoppedAt 'launch_screen' when it
  // ended at a start-up screen.
  'conversation_not_started',
  'conversation_running',
  'switch_state_changed',
  'switch_tmux_failed',
  'switch_exit_delivery_uncertain',
  'no_switch_awaiting_force',
  'pane_reset_failed',
  'switch_changed',
  'no_switch_to_cancel',
  // The account a conversation runs on is over its usage limit.
  'resume_account_limited',
  // Switching a running CLI's model.
  'model_switch_unsupported',
  'model_list_failed',
  'model_unknown',
  'cli_busy',
  'model_switch_in_progress',
  'model_rejected',
  'model_switch_unconfirmed',
  // Closing a tmux (the app's "關閉此 tmux").
  'close_cli_busy',
  'close_exit_unverified',
  // The CLI asked, on exit, about background work its exit would stop
  // (Claude Code's "Background work is running"): left with its cancel key;
  // closing by force stops that work too.
  'close_background_work',
  // The trash (restoring or purging a deleted session).
  'session_not_trashed',
  // The project's files and git (read-only).
  'repo_root_unknown',
  'path_outside_project',
  'not_a_git_repo',
  'commit_not_found',
  'repo_changed',
  'git_failed',
  // A file that likely holds secrets by its name or folder (.env, keys,
  // credentials…): never sent, by the project files view or the chat's
  // file links (capability session_files).
  'path_sensitive',
  // The chat's file links: a raw file that isn't an image the app shows.
  'unsupported_media',
  // The host's files (capability host_files):
  // not a regular file (a folder, a FIFO, a socket, a device); raw over its
  // limit (`limit` "20 MiB", `size` in bytes); too many reads (`retryAfter`
  // in seconds, also the Retry-After header); a read that took too long.
  // path_forbidden there carries `reason` (contract hostFiles.ts
  // HOST_FILES_FORBIDDEN_REASONS).
  'path_not_a_file',
  'path_too_large',
  // A download (a file as it is, a folder packed as a .zip) over its
  // limits: by size (`limit` "2 GiB", `size` in bytes) or, for a folder,
  // by how many files it holds (`files`, the most it takes, and `count`,
  // how many it reached).
  'download_too_large',
  // A new folder (POST /host-files/folders) where one of that name is already.
  'path_exists',
  'rate_limited',
  // The same Idempotency-Key for another request (contract/idempotency.ts).
  'idempotency_key_reused',
  // A request sent again while the first with its key has not answered in
  // IDEMPOTENCY_WAIT_MS: not done twice, and not left waiting either.
  'idempotency_key_in_progress',
  'path_read_timeout',
  // Unlocking a locked file (capability host_files_unlock): the path isn't locked (read it
  // as it is); the challenge is unknown, expired, used, or for something
  // else; the proof didn't hold (`reason`: password, signature, key_unknown).
  'unlock_not_needed',
  'unlock_challenge_invalid',
  'unlock_failed',
  // Carrying on after a usage limit (continuity).
  'handoff_in_progress',
  'no_handoff_target',
  'handoff_not_awaiting',
  'handoff_send_failed',
  'handoff_force_failed',
  // Relaunch and hand off (POST …/continuity/handoff/relaunch): no handoff
  // of this session failed with its CLI never taking over (ADR 0030).
  'handoff_not_retryable',
  // Carrying on from a limit hit, asked in the conversation (POST
  // …/continuity/resume-hit): the conversation no longer ends on a hit
  // nothing carries on from; the CLI didn't say when its limit resets.
  'no_limit_hit',
  'limit_reset_unknown',
  // A handoff brief (GET /sessions/:id/continuity/handoffs/:handoffId/brief):
  // its file is gone; its folder or file isn't a plain one inside the
  // session's (a symlink, a name that leads elsewhere); a short id fits more
  // than one of the session's handoffs.
  'handoff_brief_missing',
  'handoff_brief_unsafe',
  'handoff_brief_ambiguous',
  // AI assist:
  // no account and model picked yet (409); the LLM gave no usable answer
  // (502), `reason` saying why — one of the processor's codes
  // (account_limited, model_rejected, profile_unavailable, run_timeout,
  // invalid_output, runner_unavailable, run_failed).
  'assist_no_account',
  'assist_failed',
  // Delegating work to another LLM (delegation.ts): an endpoint only the
  // user's login may call was called with the local tool token; the
  // delegation's state doesn't allow the action; a delivery from a worktree
  // with uncommitted changes; a caller that isn't in a tmux the app manages;
  // LLM delegation is off for that tmux; a profile the LLM may not pick; a
  // limit reached (how many at once, how deep); the target account's quota
  // too low (an LLM's, refused), or low enough that the user has to confirm
  // starting their own anyway.
  'login_required',
  'delegation_state',
  'workspace_dirty',
  'not_in_managed_tmux',
  'delegation_disabled',
  'profile_not_allowed',
  'limit_reached',
  'quota_too_low',
  'quota_low_confirm',
  // Cleaning a delegation up: its branch isn't merged, so it isn't deleted;
  // the delegate's CLI wouldn't exit, so its tmux (and worktree) stay.
  'branch_not_merged',
  'delegate_still_running',
  // Branch lines (fork.ts): the main line has no conversation with a turn
  // to fork; closing one, its CLI wouldn't exit.
  'nothing_to_fork',
  'fork_still_running',
  // Logging an account in again (POST /account-status/:accountId/login):
  // its provider can't; one is already under way (or its code is being
  // checked); the CLI never offered a sign-in link.
  'login_unsupported',
  'login_in_progress',
  'login_start_failed',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Values some codes' texts need:
 * - no_running_cli, nothing_to_resume: `status` (the session's status);
 * - resume_unsupported: `provider`;
 * - model_list_failed: `cli` (its name) and `reason`;
 * - model_unknown: `model`;
 * - model_rejected, model_switch_unconfirmed: `reason` (what the CLI said,
 *   or why it couldn't be confirmed);
 * - cli_busy: `activity` (the session's activity);
 * - git_failed: `reason` — timeout, unavailable (no git on the host),
 *   dubious_ownership (the repo belongs to another user) or error;
 * - handoff_send_failed: `reason` (why the message couldn't go to the CLI);
 * - resume_account_limited: `until` (ISO time the account's limit resets);
 * - recovery_cwd_missing: `cwd` (the session's folder that is gone) and
 *   `folder` (the one to point at its new place: the session's project
 *   folder when that went too, else `cwd`; 2026-12-08, only added — the
 *   app offers to point at where it is now, folder-move);
 * - delegation_state: `state` (the delegation's current state);
 * - limit_reached: `limit` ('concurrent' or 'depth') and `max`;
 * - quota_too_low, quota_low_confirm: `remaining` (percent left, or '0'
 *   when the account is over its limit) and `min`; `until` when over its
 *   limit;
 * - profile_not_allowed: `profile` (when one was named);
 * - delegate_still_running: `reason` — cli_busy (replying, can't be
 *   interrupted safely), exit_unverified (didn't exit in time) or
 *   in_transition (a launch, switch or close is going on);
 * - fork_still_running: `reason`, as delegate_still_running's;
 * - path_forbidden (host-files): `reason` — denied, os_denied,
 *   outside_projects or changed;
 * - path_too_large: `limit` and `size`;
 * - download_too_large: `limit` and `size`, or `files` and `count`;
 * - rate_limited: `retryAfter` (seconds).
 * - unlock_failed: `reason` — password, signature or key_unknown.
 *
 * An optional module may answer with codes of its own, from its own
 * contract; a client that doesn't know one shows `message`, as above.
 */
export type ErrorParams = Record<string, string>;

export type ApiErrorBody = {
  code: ErrorCode;
  message: string;
  params?: ErrorParams;
  /**
   * @deprecated Contract v1: the same text as `message`, for
   * PWAs cached before error codes, which show it as-is.
   */
  error: string;
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}
