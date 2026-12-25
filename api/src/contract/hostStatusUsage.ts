// Two more views of a host's page, from the host-status extension
// (§7; tickets Q-T1428, Q-T1429):
// - 工作階段: every open session (its tmux alive), how long since it last
//   did anything and how much it holds now, to close the long idle ones —
//   GET /api/host-status/sessions;
// - 對話檔案: how much room each project's conversation files take, and of
//   which kind — GET /api/host-status/files, counted in the background and
//   kept a while (scanning is slow), never on the request.
// Both are versioned (`version`); a host without them answers 404, and
// lists neither capability in GET /meta.

/** Listed by a host that answers GET /api/host-status/sessions. */
export const HOST_STATUS_IDLE_CAPABILITY = 'host_status_idle';
/** Listed by a host that answers GET /api/host-status/files. */
export const HOST_STATUS_FILES_CAPABILITY = 'host_status_files';

/** A session idle this long or longer is "long idle": pre-chosen to close, its idle time marked. */
export const IDLE_SESSION_STALE_DAYS = 3;
/** How many days of activity each session's line shows (the newest day today). */
export const IDLE_SESSION_HISTORY_DAYS = 14;
/** At most this many activity times are sent per session (the newest), enough for the days shown. */
export const IDLE_SESSION_ACTIVITY_MAX = 400;

/** What the app titles a session by (web lib/session/sessionDisplay.ts titleFor, with its project's name). */
export type SessionNaming = { alias: string | null; autoTitle: string | null; sessionNumber?: number; cwd: string };

/**
 * Something a session has that isn't finished (docs/specs/host-status.md
 * §6a, Q-T1410): a ticket of its own, work it delegated (or was given)
 * not over yet, a branch line's own worktree not merged. Read from their
 * records, never guessed from what was said.
 */
export type OpenThread = {
  kind: 'ticket' | 'delegation' | 'branch';
  id: string;
  title: string;
  /** A ticket's number as a person reads it (`Q-T128`); null: none. */
  ref: string | null;
  /** A ticket's project, to open it in; null for the other kinds. */
  projectId: string | null;
  /**
   * Whose move it is: the person's, an AI's, the host's (checks, merge,
   * deploy, tests) — or `later`, a ticket not started: it stays in the
   * ticket list whatever becomes of the session, so it holds none open.
   */
  waits: 'you' | 'ai' | 'host' | 'later';
};

/** One open session, as 工作階段 shows it. */
export type IdleSession = {
  id: string;
  naming: SessionNaming;
  projectId: string;
  /** Its project's name; null for one without (or a deleted one). */
  projectName: string | null;
  /** The provider of its active conversation ('claude', 'codex', 'agy'), null before one is launched. */
  provider: string | null;
  /** When it last did anything: a message, a reply, a change of its CLI. */
  lastActivityAt: string;
  /** Whether its CLI is writing a reply now (never idle, whatever the time says). */
  replying: boolean;
  /**
   * The memory its programs hold now (every program under its tmux pane),
   * and their CPU use (one core = 100); null when the host's programs
   * couldn't be read (an unsupported platform, a failed read).
   */
  memoryBytes: number | null;
  cpuPercent: number | null;
  /**
   * When its turns finished, newest first, those within the last
   * IDLE_SESSION_HISTORY_DAYS days (at most IDLE_SESSION_ACTIVITY_MAX):
   * the app sorts them into days in its own time zone.
   */
  activityAt: string[];
  /**
   * What it has that isn't finished, the person's move first; empty: none.
   * null: couldn't be read now (never taken for none). Absent: a host from
   * before 2026-12-25, which doesn't say.
   */
  threads?: OpenThread[] | null;
};

/** GET /api/host-status/sessions */
export type IdleSessionsReport = {
  version: 1;
  at: string;
  /** Whether the programs' memory could be read at all (false: every memoryBytes is null). */
  usage: boolean;
  sessions: IdleSession[];
};

/** What a project's conversation files are: a CLI's transcripts, the files sent in, or Hestia's own record of it. */
export type ConversationFileKind = 'transcript' | 'uploads' | 'records';

/** One kind of a project's files: transcripts by their CLI (`provider`), the other two without. */
export type ConversationFilePart = { kind: ConversationFileKind; provider: string | null; bytes: number };

/** One conversation (a session) of a project, by the room its files take. */
export type ConversationFileEntry = {
  sessionId: string;
  naming: SessionNaming;
  bytes: number;
  lastActivityAt: string;
  /** In the trash (its files still on the disk). */
  trashed: boolean;
};

/** How many of a project's biggest conversations are sent. */
export const CONVERSATION_FILES_LARGEST = 10;

export type ConversationFilesProject = {
  /** The project's id; '' for sessions whose project is gone. */
  id: string;
  /** Its name; null for sessions whose project is gone. */
  name: string | null;
  /** Its conversations (sessions), in the trash too. */
  conversations: number;
  bytes: number;
  /** By kind, the biggest first; kinds with nothing left out. */
  parts: ConversationFilePart[];
  /** Its biggest conversations, the biggest first (CONVERSATION_FILES_LARGEST at most). */
  largest: ConversationFileEntry[];
};

/** How long a count is kept before a look at the page counts again (in the background). */
export const CONVERSATION_FILES_KEEP_MS = 10 * 60_000;

/** GET /api/host-status/files */
export type ConversationFilesReport = {
  version: 1;
  /**
   * `counting`: the first count is under way, nothing to show yet; `ready`:
   * `projects` is the count made `at`, maybe being counted again
   * (`refreshing`); `failed`: the first count failed (the next look tries
   * again).
   */
  state: 'counting' | 'ready' | 'failed';
  at: string | null;
  refreshing: boolean;
  bytes: number;
  /** Free room on the disk holding Hestia's data; null when it couldn't be read. */
  diskAvailableBytes: number | null;
  /** The projects, the biggest first; those with no files left out. */
  projects: ConversationFilesProject[];
};
