// `!` commands Hestia runs itself: for a CLI
// that runs them without recording them (Agy: nothing in its transcript, and
// its model never sees the output), a `!` command sent from the app is taken
// before it is typed (POST /sessions/:id/messages `takeable`, answered with
// `sendTaken`), run in the conversation's folder with its account's
// environment, and its output shown under the turns. Optional and removable
// as a whole: a built-in module (api/src/extensions/shell-commands/) with
// its routes under /api/shell-commands; GET /meta lists
// SHELL_RUNS_CAPABILITY while it is there.

export const SHELL_COMMANDS_MODULE_ID = 'shell-commands';
export const SHELL_RUNS_CAPABILITY = 'shell_runs';
export type ShellRunsCapability = typeof SHELL_RUNS_CAPABILITY;

/** Why a run didn't finish on its own. Codes only: the app words them. */
export const SHELL_RUN_ERRORS = ['timeout', 'interactive_command', 'spawn_failed', 'cwd_missing', 'account_unavailable', 'busy', 'interrupted'] as const;
export type ShellRunError = (typeof SHELL_RUN_ERRORS)[number];

/** How long a run may take, and how much of each stream is kept. */
export const SHELL_RUN_LIMITS = { timeoutMs: 30_000, killGraceMs: 2_000, streamBytes: 64 * 1024, runsPerConversation: 100 } as const;

/**
 * One `!` command run by Hestia. `command` as typed, without its `!`.
 * running → done (it exited: `exitCode`, or `signal` when killed by one) or
 * failed (`error`). `truncated`: a stream went past SHELL_RUN_LIMITS.streamBytes
 * and only its start is kept.
 */
export type ShellRun = {
  id: string;
  conversationId: string;
  command: string;
  startedAt: string;
  endedAt: string | null;
  state: 'running' | 'done' | 'failed';
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated?: true;
  error: ShellRunError | null;
};

/** GET /shell-commands/:sessionId: the session's runs, oldest first. */
export type ShellRunsList = { runs: ShellRun[] };

/** An event of GET /shell-commands/events?session=<id>: one run of that session, as it is now. */
export type ShellRunEvent = { type: 'shell_run'; sessionId: string; run: ShellRun };
