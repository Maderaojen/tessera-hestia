// Terminal sessions (capability terminal_session; docs/specs/terminal-session.md,
// ADR 0060): a session made by the new-session page's 只開終端機 is a shell
// in its tmux, not a conversation with a CLI. Its kind is set when it is
// made; a CLI typed into it runs there like any program, and once that CLI
// begins a conversation the session becomes a conversation session
// (capability terminal_cli_conversation, ADR 0080) — once, never back: a
// conversation session whose CLI exited stays a conversation session.

/** What a session is for: a conversation with a CLI, or a shell. */
export type SessionKind = 'conversation' | 'terminal';

/**
 * A terminal session's own fields in the session DTO (`terminal`):
 * `command`, the program in the foreground of its pane (tmux's
 * #{pane_current_command}, the way Linux names it: `zsh`, `npm`, `vim`),
 * null while not known yet or once the tmux is gone; `secret`, whether the
 * pane is asking for a password (its tty has echo off and line editing on:
 * sudo, ssh, `read -s`), for the app to mask what is typed. Older hosts
 * send no `secret` (this backend always does): read it as false.
 * `cliUnresolved` (capability terminal_cli_manual): the CLI in its
 * foreground has begun a conversation Hestia can't tell for sure, so it
 * doesn't become it by itself; the user may pick it (GET
 * /sessions/:id/terminal/conversations, then POST
 * /sessions/:id/terminal/become-conversation). Absent: no.
 */
export type TerminalSessionInfo = { command: string | null; secret?: boolean; cliUnresolved?: boolean };

/**
 * A conversation a terminal session's CLI may hold, as the pick lists it
 * (newest first): its first message, its last, when it was last written.
 */
export type TerminalCliConversation = { providerSessionId: string; title: string | null; lastUserMessage: string | null; updatedAt: string | null };

/**
 * GET /sessions/:id/terminal/conversations: the CLI in the pane's
 * foreground (`runtimeId`) and the conversations it may hold. `notStarted`:
 * its own record says nothing was sent to it yet — the list holds older
 * ones only, and it becomes the conversation by itself once something is.
 */
export type TerminalCliConversations = { runtimeId: string; conversations: TerminalCliConversation[]; notStarted: boolean };

/** POST /sessions/:id/terminal/become-conversation: the conversation picked, one of the list's. */
export type TerminalBecomeConversationRequest = { providerSessionId: string };

// The keys a terminal session's key row sends (POST
// /sessions/:id/terminal/input): enough to interrupt a program, complete,
// leave vim, less or top, and move in a shell's history. `q` is the letter,
// sent as typed.
export const TERMINAL_KEYS = ['Enter', 'Tab', 'Escape', 'Up', 'Down', 'Left', 'Right', 'C-c', 'q'] as const;
export type TerminalKey = (typeof TERMINAL_KEYS)[number];

// The longest text one input carries, in characters (a long paste; the
// request's body stays under the API's 100 KB JSON limit at three bytes a
// character).
export const TERMINAL_INPUT_MAX_CHARS = 20_000;

/**
 * POST /sessions/:id/terminal/input. `text`: typed into the pane as it is
 * (several lines go in as one paste, the way a terminal pastes), then
 * Enter unless `enter` is false. `key`: one key of TERMINAL_KEYS.
 */
export type TerminalInputRequest =
  | { text: string; enter?: boolean }
  | { key: TerminalKey };

// The pane stream's word on its own pace (GET /sessions/:id/pane/stream
// with `status=1`; a client that doesn't ask hears none, an older backend
// sends none): the host is slow to capture the pane, so the screen the
// client shows may be behind; and when it caught up again. `code`:
// `pane_capture_slow`, a capture has run past the backend's threshold
// (PANE_CAPTURE_SLOW_MS) — the host is busy; `pane_capture_failed`, a
// capture failed while the pane is still there (the host couldn't run
// tmux: out of processes, timed out). `ageMs`: how long since the last
// screen was captured, as the backend counts it (null: none yet). Said
// once as it starts, `live` once a capture lands again. Codes are only
// ever added.
export const PANE_STATUS_CODES = ['pane_capture_slow', 'pane_capture_failed'] as const;
export type PaneStatusCode = (typeof PANE_STATUS_CODES)[number];
export type PaneStreamStatus = { status: 'waiting'; code: PaneStatusCode; ageMs: number | null } | { status: 'live' };
