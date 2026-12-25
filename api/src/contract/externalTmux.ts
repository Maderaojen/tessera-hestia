import type { RuntimeId } from './runtimes.js';
import type { PermissionMode } from './permissions.js';

// Moving a tmux the user opened outside Hestia into it.
// A running program can't move between tmux servers, so "moving in" means
// continuing the same conversation in a Hestia session after the old CLI
// has ended. A built-in module (api/src/external-tmux/): its routes are
// under /api/external-tmux and GET /meta lists EXTERNAL_TMUX_CAPABILITY
// while it is there; a client that doesn't see the capability shows no
// entry for it.

export const EXTERNAL_TMUX_MODULE_ID = 'external-tmux';
export const EXTERNAL_TMUX_CAPABILITY = 'external_tmux';
export type ExternalTmuxCapability = typeof EXTERNAL_TMUX_CAPABILITY;

/** Its own error codes, as an optional module's (contract/errors.ts): a client that doesn't know one shows `message`. */
export const EXTERNAL_TMUX_ERROR_CODES = [
  // The pane isn't what the list showed any more (another process, gone, the CLI ended).
  'adopt_pane_changed',
  // The CLI is replying, or waiting on an answer in the terminal (`cli`).
  'adopt_not_ready',
  // The CLI's input box holds text not sent yet (`cli`).
  'adopt_input_not_empty',
  // This CLI's conversations can't be continued in Hestia (`cli`).
  'adopt_not_supported',
  // The account the CLI runs on isn't one of Hestia's launch options (`cli`).
  'adopt_profile_unknown',
  // No conversation was found for the pane, or the one asked for isn't one of its candidates.
  'adopt_conversation_unknown',
  // The old CLI didn't end in time; nothing was opened (`cli`).
  'adopt_exit_timeout',
  // The conversation is still open in another process.
  'adopt_conversation_held',
  // The conversation's folder is gone.
  'adopt_cwd_missing',
  // This pane is already being moved.
  'adopt_in_progress',
  // Closing a pane: a program still runs in it.
  'external_pane_busy',
  // A pane of Hestia's own (this channel's or another's): not handled here.
  'external_pane_hestia',
  // No such move (GET/POST …/adoptions/:id).
  'adoption_not_found',
  // Closing a pane this install didn't move a conversation in from: not Hestia's to close.
  'external_pane_not_adopted',
  // The old CLI runs background work its exit would stop, and the move wasn't
  // asked to stop it (`cli`, `count` when known). Nothing was done, or the
  // CLI's question was left with its cancel key.
  'adopt_background_work',
  // The CLI showed something on exit this build doesn't know; it was left
  // with its cancel key and the CLI is back at its input box (`cli`).
  'adopt_exit_menu_unknown',
  // The CLI neither ended nor came back to its input box after Hestia's
  // exit: the terminal needs a look (`cli`).
  'adopt_pane_not_restored',
] as const;
export type ExternalTmuxErrorCode = (typeof EXTERNAL_TMUX_ERROR_CODES)[number];

export function isExternalTmuxErrorCode(value: unknown): value is ExternalTmuxErrorCode {
  return typeof value === 'string' && (EXTERNAL_TMUX_ERROR_CODES as readonly string[]).includes(value);
}

/** What a pane is running: a CLI Hestia knows, a shell, or anything else. */
export type ExternalPaneKind = 'claude' | 'codex' | 'agy' | 'shell' | 'other';

/**
 * Whether the CLI can be ended for a move right now. `ready`: idle at an
 * empty input box. `input`: idle, but its input box holds text. `replying`:
 * mid-reply. `waiting`: a permission prompt or menu on screen. `unknown`:
 * the screen can't be read.
 */
export type ExternalPaneActivity = 'ready' | 'input' | 'replying' | 'waiting' | 'unknown';

/** One conversation a pane may be running, as the move dialog shows it. */
export type ExternalConversation = {
  providerSessionId: string;
  title: string | null;
  lastUserMessage: string | null;
  updatedAt: string | null;
  // Another process than the pane's own CLI holds it open (Codex's app-server
  // daemon, say): it will likely still be open after the old CLI ends, so a
  // move would wait and fail. Absent or null: not known.
  heldElsewhere?: boolean | null;
  // How Hestia's resume would start: through the CLI's own background
  // server that holds the conversation (Codex's app-server daemon), or on its own.
  resumeThrough?: 'daemon' | 'embedded';
};

export type ExternalPaneConversation =
  // Read from the CLI's own record of its process (Claude's pid file, Codex's thread lock).
  | { status: 'resolved'; conversation: ExternalConversation }
  // Only guessed from the folder's recent conversations: the user picks (newest first).
  | { status: 'candidates'; candidates: ExternalConversation[] }
  | { status: 'none' };

/** Where a new session for this folder goes, by the closest project path (as `hestia open`). */
export type ExternalProjectSuggestion =
  | { kind: 'existing'; projectId: string; name: string }
  | { kind: 'choose'; options: { projectId: string; name: string }[] }
  | { kind: 'new'; name: string };

/** Identifies a pane in a request: re-checked against tmux before anything is done. */
export type ExternalPaneRef = { server: string; paneId: string; panePid: number };

export type ExternalPane = ExternalPaneRef & {
  // 'default', or the -L name.
  tmuxSession: string;
  window: { index: number; name: string };
  paneIndex: number;
  attached: boolean;
  panesInWindow: number;
  windowsInSession: number;
  cwd: string;
  command: string;
  kind: ExternalPaneKind;
  runtimeId: RuntimeId | null;
  // Only for a CLI pane.
  activity: ExternalPaneActivity | null;
  conversation: ExternalPaneConversation | null;
  // The launch option it runs on (its label as the launch panel shows it).
  account: { profileId: string; label: string } | null;
  // Whether it can be moved in (continued), and if not why.
  adopt: { ok: true } | { ok: false; code: ExternalTmuxErrorCode };
  // Flags on the old CLI's command line that decided its permissions; they don't carry over.
  permissionFlags: string[];
  // The permission mode the continued CLI starts in (Hestia's setting).
  permissionMode: PermissionMode | null;
  projectSuggestion: ExternalProjectSuggestion;
  // Already moved into Hestia from this pane.
  adoptedInto: { sessionId: string } | null;
  // Background work the old CLI runs that its exit would stop (its own
  // shells, agents); null when none is known. Absent from APIs before it.
  backgroundWork?: { count: number | null } | null;
};

/** GET /external-tmux. `socketDir`: where tmux servers were looked for. */
export type ExternalTmuxList = { panes: ExternalPane[]; socketDir: string; scannedAt: string };

export type ExternalProjectChoice = { projectId: string } | { projectName: string };

/** POST /external-tmux/adopt. `exit`: Hestia ends the old CLI, or the user does and Hestia waits. */
export type AdoptRequest = ExternalPaneRef & {
  providerSessionId: string;
  exit: 'hestia' | 'user';
  // With exit 'hestia': stop the old CLI's background work (its own exit
  // question's "Exit and stop tasks"). Without it, a CLI running some is
  // refused (adopt_background_work) and nothing is stopped.
  stopBackgroundWork?: boolean;
} & ExternalProjectChoice;

export type AdoptionStep = 'exiting' | 'waiting_user' | 'releasing' | 'launching' | 'done' | 'failed' | 'cancelled';

/** POST /external-tmux/adopt, GET /external-tmux/adoptions/:id. */
export type AdoptionStatus = {
  id: string;
  step: AdoptionStep;
  // The Hestia session, once it exists (also on a failed resume: it stays, ready to continue).
  sessionId: string | null;
  error: { code: string; message: string; params?: Record<string, string> } | null;
};

/** POST /external-tmux/open-here: a new session in the pane's folder; the pane is left as it is. */
export type OpenHereRequest = ExternalPaneRef & ExternalProjectChoice;

/** POST /external-tmux/close: closes the pane (only when it is back at a shell). */
export type ClosePaneRequest = ExternalPaneRef;
