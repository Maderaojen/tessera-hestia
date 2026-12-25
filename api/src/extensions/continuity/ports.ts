import type { PermissionMode } from '../../contract/permissions.js';
import type { ContinuityHandoff, LimitHit } from '../../contract/continuity.js';
import type { ModuleCliMove, ModuleCliState, ModuleHandoffRecord, ModuleHost, ModuleLaunchProfile, ModuleSendResult } from '../../module-host/types.js';

// Everything continuity/ reads from or does to the rest of the app. The
// real implementations are in wiring.ts; tests pass their own.

/** Where a session's CLI stands. */
export type SessionView = ModuleCliState;

export type QuotaReading = {
  // The lower of the 5-hour and 7-day remaining percent; null when neither is known.
  remainingPercent: number | null;
};

export type ContinuityPorts = {
  listSessionIds(): Promise<string[]>;
  readSession(sessionId: string): Promise<SessionView | null>;
  // The hit the session's active conversation ends on, if any.
  readLimitHit(sessionId: string): Promise<{ conversationId: string; hit: LimitHit } | null>;
  send(sessionId: string, text: string): Promise<ModuleSendResult>;
  notify(sessionId: string, body: string, event: ContinuityPushEvent): Promise<void>;
  now(): Date;

  // Quota, from the account-status snapshot; refreshQuota asks for a newer
  // one (rate limited by account-status itself).
  readQuota(accountId: string): Promise<QuotaReading | null>;
  refreshQuota(): void;
  listProfiles(): Promise<ModuleLaunchProfile[]>;
  // Accounts over their usage limit (account-status/limits.ts): a hit's
  // reset recorded on its account, and read back when picking a target.
  recordAccountLimit(accountId: string, until: string): Promise<void>;
  accountLimitedUntil(accountId: string): Promise<string | null>;

  // Stops the reply in progress, as the stop button does.
  interrupt(sessionId: string): Promise<void>;
  // Exit the running CLI and start `profileId` in the same tmux, as a new conversation.
  // `expectedConversationId`: the source must still own the CLI at the atomic claim.
  // `force`: the user chose not to wait for a reply that can't be
  // interrupted safely; the CLI is ended by resetting its pane.
  switchProfile(sessionId: string, profileId: string, options?: { force?: boolean; expectedConversationId?: string; permissionMode?: PermissionMode; unlessReplying?: boolean }): Promise<ModuleCliMove>;

  // The brief's file, relative to the session's cwd, and its absolute path
  // (what the CLIs are told). Only its folder is made: a CLI's write tool
  // may refuse to overwrite a file it never read.
  prepareBrief(sessionId: string, handoffId: string): Promise<{ file: string; absolute: string }>;
  // What the CLI wrote as the brief. A brief written under the right name
  // but elsewhere in the working folder (a CLI that misread the path) is
  // moved into place first. null when there is none.
  findBrief(sessionId: string, file: string): Promise<string | null>;
  writeBrief(sessionId: string, file: string, content: string): Promise<void>;
  // Writes the handoff onto the conversation it started; false when that
  // didn't work (retried on the next step).
  markHandoffSegment(sessionId: string, conversationId: string, record: ModuleHandoffRecord): Promise<boolean>;
  // The brief as it is now and when it last changed (an 'incoming' handoff
  // looks for the notes the CLI taking over added); null when it is gone.
  readBriefMeta(sessionId: string, file: string): Promise<{ text: string; modifiedAt: string } | null>;
  // The app's own part of a brief: where things stand and how to pick up,
  // with the whole recorded conversation written beside it.
  mechanicalBrief(sessionId: string, handoff: ContinuityHandoff): Promise<string>;
  // What other features add to the brief for this session (a delegate's
  // instructions for delivering its work), or null; it goes at the end.
  briefAddendum(sessionId: string): Promise<string | null>;
  // Whether the CLI took `text` in whole, as its latest user message since
  // `since`: 'partial' when what arrived is cut short (a part of it),
  // 'missing' when nothing has arrived yet, 'unknown' when there is no
  // transcript to tell from.
  checkDelivered(sessionId: string, text: string, since: string): Promise<'exact' | 'partial' | 'missing' | 'unknown'>;

  // The launch guard (ADR 0030): the brief as the first message of the CLI taking over.
  firstMessage: ModuleHost['firstMessage'];
  // Starts `profileId` in the session's tmux, which has no CLI running (the
  // one taking over quit), as a new conversation.
  launchProfile(sessionId: string, profileId: string, options?: { permissionMode?: PermissionMode }): Promise<ModuleCliMove>;
  // The conversation a handoff started (the one written with its id), as
  // the registry has it; null when none is. For a handoff recorded as done
  // whose CLI never took over (handoff-driver.ts recoverLost).
  readHandoffConversation(sessionId: string, handoffId: string): Promise<HandoffConversation | null>;
};

export type HandoffConversation = {
  conversationId: string;
  // No later conversation in the session.
  latest: boolean;
  turns: number;
  endedAt: string | null;
  endReason: string | null;
  profileId: string | null;
  permissionMode: PermissionMode | null;
  record: ModuleHandoffRecord;
  // The brief's absolute path (record.briefFile is relative to the session's folder).
  briefPath: string | null;
};

/** A continuity push: the person has to act, or only told what it did by itself (fyi: the app shows it; ADR 0125). */
export type ContinuityPushEvent = 'continuity.needs_you' | 'continuity.progress';
