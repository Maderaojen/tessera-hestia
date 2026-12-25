import type { PermissionMode } from '../../contract/permissions.js';
import type { Provider } from '../../contract/runtimes.js';
import type { ConversationEndReason, ConversationStartReason, Turn } from '../../contract/sessions.js';
import type { SegmentHandoffRecord as ModuleHandoffRecord } from '../../records/types.js';

// The conversations with their turns, their archive, and what the recaps
// answer about them.
// Part of the module host's types: modules reach it through ../types.ts.

/**
 * A conversation of a session (ModuleHost.conversations): where it is, its
 * turns, and how far its session has got. `replying`: its session's active
 * conversation, with a reply being written; then `replyingTurnStored` says
 * whether the turn being answered is among `turns` yet (it is imported once
 * its transcript settles; absent: it is there).
 */
export type ModuleConversation = {
  sessionId: string;
  tmuxName: string;
  projectId: string | null;
  conversationId: string;
  provider: Provider | null;
  sequence: number;
  startedAt: string;
  endedAt: string | null;
  turns: Turn[];
  replying: boolean;
  replyingTurnStored?: boolean;
  trashed: boolean;
  /**
   * How it started and ended, the launch profile it ran on with its
   * permission mode, and the handoff it started from (null: none).
   */
  startReason: ConversationStartReason;
  endReason: ConversationEndReason;
  launch: { profileId: string; permissionMode: PermissionMode | null } | null;
  handoff: ModuleHandoffRecord | null;
};

/** Where a conversation can be read (upstream/view.ts), for a brief that points at it instead of copying it (ADR 0023). */
export type ModuleConversationPlaces = {
  /** Hestia's own archive of its turns (JSONL), when there is one. */
  archiveFile: string | null;
  /** The CLI's own transcript, and its format. */
  transcriptFile: string | null;
  transcriptFormat: 'jsonl' | 'sqlite' | null;
  /** Its recap, when it has one. */
  recapFile: string | null;
};

/** A handoff as it is written on the conversation it started, with its brief's file (relative to the session's folder). */
export type { SegmentHandoffRecord as ModuleHandoffRecord } from '../../records/types.js';

/**
 * A session changed (ModuleHost.conversations.onChanged): gone (deleted or
 * moved to the trash), or updated or back from the trash, with its active
 * conversation, the one being replied in, and a fingerprint of each
 * conversation's turns (it changes whenever they do).
 */
export type ModuleConversationsChange =
  | { sessionId: string; type: 'deleted' }
  | { sessionId: string; type: 'update' | 'restored'; activeConversationId: string | null; replyingConversationId: string | null; fingerprints: Record<string, string> };

/**
 * A conversation as Hestia archived it (ModuleHost.dialogue.history): the
 * host it was archived on (its name's first part, lower case:
 * contract/hosts.ts hostId), `peer` the copy it was read from (null: this
 * host's own archive), its session and tmux as that host knew them.
 */
export type ModuleArchivedConversation = {
  host: string;
  peer: string | null;
  sessionId: string;
  tmuxName: string | null;
  conversationId: string;
  provider: string | null;
  turns: Turn[];
};

/**
 * A project's archived conversations from every host, oldest first by their
 * first turn; `unmatched` the conversations (any project's) that couldn't be
 * tied to a project, `droppedTurns` the turns left out as already in an older
 * record.
 */
export type ModuleDialogueHistory = { conversations: ModuleArchivedConversation[]; unmatched: number; droppedTurns: number };

/** A conversation of a session, as the core names it to a module (ModuleConversationRecaps). */
export type ModuleConversationRef = { sessionId: string; tmuxName: string; projectId: string | null; conversationId: string; provider: Provider };

/**
 * What the core reads of the conversation recaps (HestiaModule
 * .conversationRecaps, docs/specs/conversation-recap.md 「模組與接點」):
 * `file`, the file a conversation's recap is in, when it has one (the
 * briefs of a branch line, a delegation and a handoff point at it).
 * Without the module there is none. Next: the
 * recap's one-line title, which naming a session will read here.
 */
export type ModuleConversationRecaps = {
  file(conversation: ModuleConversationRef): Promise<string | null>;
};

/**
 * Every conversation of every session as a module reads them, turns
 * included (the recaps). Optional,
 * added 2026-12-17.
 */
export type ModuleConversationsPort = {
  /** Every conversation of every session, the trash's too. */
  list(): Promise<ModuleConversation[]>;
  /** A session's conversations; null when there is no such session or it is in the trash. */
  ofSession(sessionId: string): Promise<ModuleConversation[] | null>;
  /** One conversation, its session in the trash or not. */
  get(sessionId: string, conversationId: string): Promise<ModuleConversation | null>;
  /** Where one can be read; every place null when there is no such conversation (or its session is in the trash). */
  places(sessionId: string, conversationId: string): Promise<ModuleConversationPlaces>;
  /** Writes the handoff a conversation started from on it; false when there is no such conversation. */
  recordHandoff(sessionId: string, conversationId: string, handoff: ModuleHandoffRecord): Promise<boolean>;
  /** Every change to a session as it touches its conversations; returns the unsubscribe. */
  onChanged(listener: (change: ModuleConversationsChange) => void): () => void;
};

/**
 * Where a conversation's own files sit beside Hestia's archive of its
 * turns (dialogue/store.ts): `fileBeside` names one with `suffix`
 * (`.recap.json`); `host` is the archive's host folder, which a file
 * records as part of its identity. Optional, added 2026-12-17.
 */
export type ModuleDialoguePort = {
  host: string;
  fileBeside(conversation: { tmuxName: string; conversationId: string; provider: Provider }, suffix: string): string;
  /**
   * A project's archived conversations from every host: this host's
   * archive and the read-only copies of other hosts', each tagged with its host, a turn kept
   * in two records given once. For analysis only: none of them is a
   * session, and nothing else (conversations, sessions.findText…) lists
   * another host's. Read only. Optional, added 2026-12-20.
   */
  history?(projectId: string): Promise<ModuleDialogueHistory>;
  /**
   * This host's own archive as a paired host copies it
   * (dialogue/share.ts; docs/specs/host-peers.md 第二層): its files
   * (*.jsonl, *.recap.json, by their path from the archive's root), one
   * file's bytes (null unless it is one listed, under the root, through
   * no link, at most `maxBytes`), and the projects and sessions' folders
   * a copy ties them to. Never another host's copy. Optional, added
   * 2026-12-20.
   */
  shared?: {
    files(): Promise<{ path: string; size: number; mtimeMs: number }[]>;
    read(relative: unknown, maxBytes: number): Promise<Buffer | null>;
    describe(): Promise<{
      projects: { id: string; name: string; path: string | null; remote: string | null; deletedAt?: string }[];
      folders: Record<string, { projectId?: string; cwd?: string }>;
    }>;
  };
  /**
   * Where other hosts' read-only copies are kept, one folder a peer
   * (`<peer>/peer.json`, `<peer>/dialogue/…`; docs/specs/peer-dialogue.md
   * §1): what `history` reads and a module copying a peer writes.
   * Optional, added 2026-12-20.
   */
  peersDir?: string;
};
