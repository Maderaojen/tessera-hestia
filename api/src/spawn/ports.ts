import type { PermissionMode } from '../contract/permissions.js';
import type { SpawnWorkspace } from '../contract/workspace.js';
import type { CliSendOutcome, CliState } from '../records/cli-state.js';
import type { CloseOutcome } from './session.js';
import type { RemovalRefusal } from './workspace.js';
import type { ScreenReading } from '../launch-guard/decide.js';
import type { LaunchScreenKind } from '../runtimes/launch-screen.js';

// What spawn/startup.ts reads from or does to a session's CLI. Delegation
// and branch lines pass their own ports (real ones in their wiring.ts,
// fakes in tests), which carry these among the rest.

/** A session's CLI as a delegation or a branch line sees it. */
export type SessionView = CliState & {
  // A CLI is bound to it (launched, or being launched).
  provider: string | null;
  launching: boolean;
  // The launch screen it is stopped at, as the poller last recorded it
  // (the trust prompt is answered from here; any other is read off the
  // pane by the launch guard).
  startupPrompt: LaunchScreenKind | null;
  // A permission or question the CLI waits on.
  interaction: boolean;
  lastError: string | null;
};

export type SendOutcome = CliSendOutcome;

export type ProfileInfo = { id: string; label: string };

/** An account's headroom: its remaining percent, and when a limit seen on it resets. Unknown is null. */
export type QuotaReading = { remainingPercent: number | null; limitedUntil: string | null };

export type SpawnPorts = {
  // Any session's CLI; null when the session is gone.
  readChild(sessionId: string): Promise<SessionView | null>;
  // Answers the CLI's start-up trust prompt with "trust".
  answerTrust(sessionId: string): Promise<'answered' | 'unsure'>;
  send(sessionId: string, text: string): Promise<SendOutcome>;
  // Whether the CLI took `text` in whole as its latest user message since
  // `since` (continuity's read-back).
  checkDelivered(sessionId: string, text: string, since: string): Promise<'exact' | 'partial' | 'missing' | 'unknown'>;
  // One look at the CLI's screen (launch-guard/screen.ts); null when it
  // can't be read.
  readScreen(sessionId: string): Promise<ScreenReading | null>;
  // Answers a launch screen the way its catalog entry says (ADR 0046).
  answerScreen(sessionId: string, kind: LaunchScreenKind, choice: string): Promise<'answered' | 'not_shown' | 'unsure'>;
};

/** What starting and ending a piece of work in a tmux of its own needs besides: the same for a delegation and a branch line. */
export type SpawnedWorkPorts = SpawnPorts & {
  now(): Date;
  // A short id for a new record, and an id for its session.
  newId(): string;
  newSessionId(): string;

  listProfiles(): Promise<ProfileInfo[]>;
  // The quota of the account behind a profile: the account-status snapshot,
  // and whether continuity has seen it over its limit.
  readQuota(profileId: string): Promise<QuotaReading>;
  // `folder`, resolved, when the project may be read under it
  // (files/project-roots.ts: its paths, its worktrees, a ticket's workspace
  // among them); null otherwise or when it isn't there.
  folderInProject(projectId: string, folder: string): Promise<string | null>;
  // Makes the planned worktree; one already there on the right branch is
  // taken as it is. Throws when that can't be done.
  ensureWorkspace(workspace: SpawnWorkspace): Promise<void>;
  // The permission mode one of `profileId` started from tmux `sessionId`
  // gets: the user's `requested` one, else that tmux's or the global
  // setting; `llm` caps it below yolo (permission-modes/policy.ts).
  launchPermissionMode(input: { sessionId: string; profileId: string; requested?: PermissionMode; llm?: boolean }): Promise<
    { ok: true; mode: PermissionMode } | { ok: false; code: 'permission_mode_unsupported' | 'permission_mode_unavailable'; message: string }
  >;
  // Closes its tmux as the app's 關閉此 tmux does: its CLI asked to exit
  // first (`force`: closed even when the exit can't be confirmed).
  // `closed` is false when there was no tmux left to close.
  closeChild(sessionId: string, force?: boolean): Promise<CloseOutcome>;
};

/** Removing a worktree and its branch, or why not. */
export type RemovedWorkspace = { ok: true; removed: boolean; branchDeleted: boolean } | RemovalRefusal;
