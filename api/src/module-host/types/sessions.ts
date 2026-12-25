import type { PushEvent } from '../../contract/pushTiers.js';
import type { FindPlace } from '../../contract/textFind.js';
import type { SessionHoldSource as ModuleSessionHoldSource } from '../../services/session-holds.js';
import type { Request } from 'express';

// The sessions as a module reads them, hears of them and speaks to them,
// with what the tmux sessions under them are.
// Part of the module host's types: modules reach it through ../types.ts.

/**
 * A session as a module reads it: its names, where it is and how far it
 * has got — nothing of tmux or the CLI. `finishedTurns` counts the turns
 * of all its conversations whose reply is done.
 */
export type ModuleSession = {
  id: string;
  alias: string | null;
  autoTitle: string | null;
  projectName: string;
  /** Version 4. */
  projectId: string;
  /** Its number in its project (#2), as the app titles it; null for an older one without. Version 4. */
  sessionNumber: number | null;
  cwd: string;
  finishedTurns: number;
  replying: boolean;
  lastActivityAt: string;
  /** It is a delegation's own session (a delegate), which may delegate no further than the depth limit. 2026-12-13, only added, optional. */
  delegate?: boolean;
};

/**
 * Which session a request from the local tool token comes from: the
 * `hestia` command run inside a tmux the app manages says the tmux's name
 * (header `X-Hestia-Tmux`, as `hestia delegate` finds its own session).
 * Where its CLI works: the branch and, in a linked worktree, its folder.
 */
export type ModuleSessionIdentity = {
  sessionId: string;
  sessionNumber: number | null;
  projectId: string;
  conversationId: string | null;
  /** Its finished turns so far, across its conversations. */
  turn: number;
  branch: string | null;
  /** `branch` is its repo's default one (git/landing.ts defaultBranch). Version 4 (2026-12-25, only added; optional: a module reads its absence as not). */
  onDefaultBranch?: boolean;
  worktree: string | null;
  /**
   * The CLI's own id of its active conversation (Claude Code's
   * session_id), as ModuleTurnEnded says it: null until the CLI has one;
   * left out by a host of before 2026-11-08. Version 3.
   */
  providerSessionId?: string | null;
  /**
   * The CLI of its active conversation ('claude', 'codex'), null before
   * one is launched, and whether the app launched it (not one adopted from
   * a tmux found running), so what the app adds to a launch (a module's
   * cliSettings) is in it — as ModuleTurnEnded says them. Left out by a
   * host of before 2026-11-08 (ticket 「工單可以帶進對話區」). Version 3.
   */
  provider?: string | null;
  launchedByApp?: boolean;
};

/**
 * A session's files on the host (ModuleHost.sessions.files), in the trash
 * or not: its names, its record's size in Hestia's registry, the folder
 * its uploads go to (maybe never made), and each conversation's
 * transcript with the folders its CLI keeps beside it for that
 * conversation (Claude Code's subagents and tool results).
 */
export type ModuleSessionFiles = {
  id: string;
  projectId: string;
  alias: string | null;
  autoTitle: string | null;
  sessionNumber: number | null;
  cwd: string;
  lastActivityAt: string;
  trashed: boolean;
  recordBytes: number;
  uploads: string;
  transcripts: { provider: string | null; file: string; folders: string[] }[];
};

/** A conversation of the person's own a module starts for them (ModuleHost.sessions.start). */
export type ModuleSessionStart = { projectId: string; folder: string; title: string; message: string; profile: string };

/**
 * A turn that just ended (the CLI's transcript said so, as a finished
 * reply's notification reads it): which, and of what CLI. `launchedByApp`:
 * the app started the CLI of its conversation (not one adopted from a
 * tmux it found running), so what the app adds to a launch is in it.
 * Version 3.
 */
export type ModuleTurnEnded = {
  sessionId: string;
  conversationId: string;
  turnIndex: number;
  provider: string | null;
  /** The CLI's own id of the conversation (Claude Code's session_id). */
  providerSessionId: string | null;
  launchedByApp: boolean;
  /**
   * The reply as the CLI handed it to its own hook for this turn
   * (cli-events/, matched by the turn's prompt id), when it did: the
   * authority over the transcript, which may not have it yet. Absent for a
   * CLI without the hook. Version 4.
   */
  reply?: string;
};

/**
 * What a finished turn did, read from the CLI's transcript and git: the
 * text of the LLM's last reply (never a tool's output nor the user's
 * words), the commands it ran in full and how each ended, how many files
 * its edit tools changed, and the commits made in its worktree while it
 * went on. Version 3.
 */
export type ModuleTurnActivity = {
  reply: string | null;
  /**
   * The commands it ran, and how each ended; since 2026-11-21 those its
   * subagents ran while it went on too (Claude Code's subagent transcripts,
   * process/subagents.ts claudeSubagentRuns).
   */
  runs: { command: string; ok: boolean; exitCode: number | null }[];
  editedFiles: number;
  commits: string[];
  /**
   * The CLI version its transcript says wrote it (Claude Code's `version`,
   * Codex's `cli_version`), null when it doesn't say; left out by a host
   * of before 2026-11-08.
   */
  cliVersion?: string | null;
  /**
   * How many files in its worktree were changed since the turn began and
   * are not committed, by any means — shell commands included, which
   * `editedFiles` doesn't see. Read from git at the turn's end, for the
   * session's latest turn; a deleted file isn't counted. Left out by a host
   * of before 2026-11-20 (none then).
   */
  uncommittedFiles?: number;
};

/**
 * A finished turn as a module reads it: what the user said (follow-ups
 * too), the reply, when its first message was sent, and where it is (its
 * conversation and index there; left out by a host of before 2026-11-08).
 */
export type ModuleTurn = { user: string; assistant: string; at: string | null; conversationId?: string; turnIndex?: number };

/** A place in a session's conversations: a message of a turn (a follow-up by its index). */
export type ModuleTurnPlace = { conversationId: string; turnIndex: number; part: 'user' | 'followUp' | 'assistant'; followUpIndex: number | null };

/** Where some words are said: the place, when, and the words around them. */
export type ModuleTextHit = ModuleTurnPlace & { sessionId: string; at: string | null; snippet: string };

/** How one of a session's conversations starts: its first message. */
export type ModuleOpening = ModuleTurnPlace & { at: string | null; text: string };

/** A compaction of a conversation (ModuleHost.sessions.compactions). */
export type ModuleCompaction = { id: string; at: string; summary: string | null };

/**
 * What came of a message a module sent as the user's (sessions.send):
 * `sent`, typed into the CLI's box — `queued` when a reply was being
 * written, so the CLI holds it until that reply is over; `held`, not typed,
 * the CLI waits on something on its screen (its start-up screen, a
 * permission or a question, text typed in the terminal) that the message
 * would land in, or a screen it can't tell is its box; `not_running`, no
 * such session or no CLI running in it; `failed`, a CLI running there but
 * the message not typed for another reason (`code`: the check that
 * refused it, or `send_failed` when typing it threw). Version 3
 * (2026-11-10; `failed` and the held reason `launch_screen_unknown`
 * only added the same day: before, such a failure read `not_running`).
 * `message` says why in the backend's own words, for a record or a log;
 * optional only for a stand-in: the host always gives it.
 */
export type ModuleSendOutcome =
  | { status: 'sent'; queued: boolean }
  | { status: 'held'; reason: 'startup_prompt_pending' | 'interaction_pending' | 'input_box_has_text' | 'launch_screen_unknown' }
  | { status: 'not_running'; message?: string }
  | { status: 'failed'; code: string; message?: string };

/** Hestia's own word queued for a session (ModuleHost.sessions.relay): from Hestia, tagged by the asker. */
export type ModuleRelayRequest = {
  from: 'hestia';
  /** The asker's own name for what it is about (`ledger.worktree:<ticket>`), told back with how it ended. */
  tag: string;
  /** Dropped once the session's CLI has stayed ended this long (absent: it waits for the CLI to run again, as a session's message does). */
  endedAfterMs?: number;
};

/** How one of Hestia's queued words ended: typed in and read back, or dropped (the session gone, its CLI ended, it never arrived). */
export type ModuleRelaySettled = { id: string; tag: string; to: string; outcome: 'delivered' } | { id: string; tag: string; to: string; outcome: 'dropped'; reason: 'gone' | 'ended' | 'not_delivered' };

/** The queue Hestia's words go through (HestiaModule.sessionRelay; the session-mention extension's). */
export type ModuleSessionRelay = {
  relay(input: ModuleRelayRequest & { to: string; text: string }): Promise<{ ok: true; id: string } | { ok: false; code: string }>;
  /** Called once, when the module is registered: how each of Hestia's words ended is told to `listener`. */
  onSettled(listener: (settled: ModuleRelaySettled) => void): void;
};

/** What holds a session's CLI for now, asked by its id (ModuleHost.sessions.registerHold). */
export type { SessionHoldSource as ModuleSessionHoldSource } from '../../services/session-holds.js';

/** A delegation not over, or a branch line whose own worktree isn't merged (ModuleHost.sessions.spawnedWork). */
export type ModuleSpawnedWork = {
  kind: 'delegation' | 'branch'; id: string; title: string;
  parentSessionId: string | null; childSessionId: string | null; waits: 'you' | 'ai';
};

/** One of this install's own tmux sessions: its name, when it was made, its pane's command, its server. Version 4. */
export type ModuleTmuxSession = { name: string; createdAt: number; command: string; socket: string };

export type ModuleSessionsPort = {
  /** Every session not in the trash. */
  list(): Promise<ModuleSession[]>;
  /** One session, or null when there is none (or it is in the trash). */
  get(id: string): Promise<ModuleSession | null>;
  /** Its latest `count` finished turns, across its conversations, oldest first. */
  recentTurns(id: string, count: number): Promise<ModuleTurn[]>;
  /**
   * Where `text` is said in the sessions' conversations (case ignored, as
   * GET /sessions/search finds it), the sessions active most recently
   * first, at most `perSession` places in each and `limit` in all;
   * `sessionId` keeps to that one.
   */
  findText(text: string, options: { limit: number; perSession: number; sessionId?: string }): Promise<ModuleTextHit[]>;
  /**
   * Every message of a session where `query` is, and how many times,
   * found in the text as the chat shows it (contract/textFind.ts), in
   * the timeline's order; null when there is no such session. Only
   * added, optional (a host of before 2026-12-01 has none).
   */
  findPlaces?(id: string, query: string): Promise<FindPlace[] | null>;
  /**
   * The delegations not over and the branch lines not merged, with the
   * sessions on either end (module-host/spawned-work.ts). 2026-12-25,
   * only added, optional: without it a module knows of none.
   */
  spawnedWork?(): Promise<ModuleSpawnedWork[]>;
  /** How each of its conversations starts, oldest first (empty ones left out). */
  openings(id: string): Promise<ModuleOpening[]>;
  /**
   * Every tmux pane's root pid on the app's servers whose tmux is a
   * session's (not in the trash): pid → session id. What a program on the
   * host runs under. Version 4.
   */
  panes(): Promise<Map<number, string>>;
  /** Whether the session has a record, in the trash or not. Version 4. */
  recorded(id: string): Promise<boolean>;
  /** Sets (or clears) the name made for it; false when there is no such session. */
  setAutoTitle(id: string, title: string | null): Promise<boolean>;
  /** Called when a session changes (its turns, its names, a reply ending) or goes; returns the unsubscribe. */
  onChanged(listener: (sessionId: string, session: ModuleSession | null) => void): () => void;
  /**
   * The session a tool-token request comes from, or null: a login's
   * request, no tmux name, or one that isn't a session of the app's
   * (or is in the trash). Version 2.
   */
  identify(req: Request): Promise<ModuleSessionIdentity | null>;
  /** The same as identify gives, for a session by its id (not in the trash). Version 3. */
  identity(id: string): Promise<ModuleSessionIdentity | null>;
  /**
   * Called once each time a session's turn ends; returns the unsubscribe.
   * A turn the CLI opened by itself (woken without a prompt, the session
   * idle meanwhile) ends too: its reply lands on the last turn, which is
   * told again (2026-11-08). Version 3.
   */
  onTurnEnded(listener: (ended: ModuleTurnEnded) => void): () => void;
  /**
   * What one of its finished turns did, or null when it can't be read
   * (no such turn, a CLI whose transcript isn't read so, the transcript
   * gone or not matching the stored turn). Version 3.
   */
  turnActivity(id: string, conversationId: string, turnIndex: number): Promise<ModuleTurnActivity | null>;
  /**
   * Where its conversation's CLI compacted it, oldest first, with each
   * summary (null when the CLI has cleared it): empty for a CLI whose
   * transcript doesn't say, or a transcript not found; null when there is
   * no such session (or it is in the trash) or conversation. Version 4
   * (2026-12-04, only added, optional).
   */
  compactions?(id: string, conversationId: string): Promise<ModuleCompaction[] | null>;
  /**
   * Sends `text` into the session's conversation as the user's own
   * message: the very send of the chat's composer (POST
   * /sessions/:id/messages) — its checks before typing, the delivery
   * watch, the turn going to replying, a message sent mid-reply waiting
   * in the CLI's own queue. Starts nothing: a session whose CLI isn't
   * running is `not_running`. Version 3 (2026-11-10).
   */
  send(id: string, text: string): Promise<ModuleSendOutcome>;
  /**
   * Its name as `hestia session list` shows it, its project's name (null
   * without one) and its folder; null when there is no such session (or
   * it is in the trash). Version 4.
   */
  title(id: string): Promise<{ name: string; project: string | null; cwd: string } | null>;
  /**
   * Whether its CLI can be told something now, as a delegated session's
   * parent is (sessions/readyToBeTold.ts): running, at its input
   * box with nothing on screen, not switched, handed off or held by
   * continuity, and quiet a while. Null when the session is gone. Version 4.
   */
  readyForInput(id: string, now: Date): Promise<boolean | null>;
  /**
   * Whether a message sent since `since` reached its conversation
   * (services/app-send.ts checkDelivered). Version 4.
   */
  delivered(id: string, text: string, since: string): Promise<'exact' | 'partial' | 'missing' | 'unknown'>;
  /**
   * Whether its CLI runs (or is being switched or relaunched): false once
   * it has ended; null when the session is gone. 2026-12-12, only added,
   * optional.
   */
  cliRunning?(id: string): Promise<boolean | null>;
  /**
   * Registers what the module holds a session's CLI for (a carry-on
   * waiting for its usage limit to reset, a handoff under way:
   * services/session-holds.ts), so what watches the CLI doesn't read the
   * wait as idleness; returns the unregister. `readyForInput` asks the
   * source, so a source never asks `readyForInput`.
   */
  registerHold(source: ModuleSessionHoldSource): () => void;
  /**
   * What other features have to tell a CLI taking this session over (a
   * delegate's how to deliver its work: services/brief-addendum.ts);
   * null when none has.
   */
  briefAddendum(id: string): Promise<string | null>;
  /**
   * A push about it, as its own notifications are: titled by its name
   * (else its folder), opening it, replacing the last with the same
   * `topic` there. Nothing when it is gone (or in the trash).
   */
  notify(id: string, push: { body: string; topic: string; event: PushEvent }): Promise<void>;
  /**
   * Hestia's own word to a session (ADR 0107): queued as `hestia agent
   * tell`'s messages are (module-host/session-relays.ts) — kept on disk,
   * typed once its CLI is idle, read back, never lost to a restart —
   * marked as Hestia's (`text` is one line, already wrapped as a
   * hestiaNotice). How it ended is told to `onRelaySettled`'s listeners
   * with `tag`. `relay_unavailable` when nothing keeps the queue
   * (session-mention off). 2026-12-12, only added, optional.
   */
  relay?(to: string, text: string, options: ModuleRelayRequest): Promise<{ ok: true; id: string } | { ok: false; code: string }>;
  /** Hears how each of Hestia's queued words ended (relay); returns the unsubscribe. 2026-12-12, only added, optional. */
  onRelaySettled?(listener: (settled: ModuleRelaySettled) => void): () => void;
  /**
   * Every session's files (ModuleSessionFiles), in the trash too: what a
   * count of the room conversations take reads. Read by host-status's
   * 對話檔案 in the background. 2026-12-16, only added, optional.
   */
  files?(): Promise<ModuleSessionFiles[]>;
  /**
   * A new conversation of the person's own, started for them from a
   * module's route that takes only their login (spawn/own-start.ts): a
   * plain session of `projectId`, as 新對話 makes one — no parent, not a
   * delegation nor a branch line — in `folder` (one of the project's: a
   * path of it or a worktree of its repos), named `title`, on `profile`
   * (a launch profile's id, or `auto` / `auto:<provider>`, chosen as
   * `delegations.start` chooses), and told `message` as its first once
   * its CLI is at its input box; the folder's trust prompt answered for
   * the person, who asked for it to be worked in. Returns once the
   * session is made (its launch goes on in the background, and a launch
   * that fails shows in the conversation); a refusal is
   * `launch_profile_unavailable`, `path_outside_project` or
   * `session_create_failed`. 2026-12-13, only added, optional.
   */
  start?(input: ModuleSessionStart): Promise<{ ok: true; sessionId: string; profileId: string } | { ok: false; code: string; message: string }>;
};

/**
 * This install's own tmux sessions, for clearing up after it: only names
 * with its prefix and an id, on its own server. Version 4.
 */
export type ModuleTmuxPort = {
  own(): Promise<ModuleTmuxSession[]>;
  /** Every session's tmux name, those in the trash included. */
  sessionNames(): Promise<{ id: string; tmuxName: string }[]>;
  /** Whether a pane's command is a shell: the CLI it ran is gone. */
  isShell(command: string): boolean;
  /** Ends one, on the server it was listed on. */
  kill(name: string, socket: string): Promise<void>;
};
