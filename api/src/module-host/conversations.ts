import { DIALOGUE_PEERS_DIR, DIALOGUE_ROOT } from '../config.js';
import { projectHistory, type DialogueHistoryDeps } from '../dialogue/history.js';
import { describeShared, listSharedFiles, readSharedFile } from '../dialogue/share.js';
import { dialogueFile, ARCHIVE_HOST } from '../dialogue/store.js';
import { readRemotes } from '../git/repo-reader.js';
import { listAllProjects, listProjects } from '../project-store/index.js';
import * as registry from '../registry/index.js';
import * as sessionStream from '../streams/session-stream.js';
import { awaitedTurnLanded } from '../sync/turns.js';
import { activeTurnPhase, isTrashed, turnsFingerprint, type ManagedSession } from '../records/types.js';
import type { ModuleConversation, ModuleConversationsChange, ModuleHost } from './types.js';

// The sessions' conversations as a module reads them (ModuleHost
// .conversations, .dialogue): their turns, which one a reply is being
// written in, and each session's changes as they touch its conversations.
// Nothing of tmux, the CLI or the registry's own record goes out.
// `dialogue.history` reads the archive instead (dialogue/history.ts): this
// host's and other hosts' copies, for analysis, never as sessions.

// Nothing newly read: whether the turn being answered is stored already.
const NO_TURN_CHANGES = { newTurns: [], grownLast: null };

/** A session's conversations as a module sees them. */
export function conversationsOf(session: ManagedSession): ModuleConversation[] {
  const trashed = isTrashed(session);
  const replying = activeTurnPhase(session) === 'replying' ? session.activeConversationId ?? null : null;
  return (session.conversations ?? []).map((conversation) => ({
    sessionId: session.id,
    tmuxName: session.tmuxName,
    projectId: session.projectId ?? null,
    conversationId: conversation.id,
    provider: conversation.provider,
    sequence: conversation.sequence,
    startedAt: conversation.startedAt,
    endedAt: conversation.endedAt,
    turns: conversation.turns,
    replying: conversation.id === replying,
    ...(conversation.id === replying ? { replyingTurnStored: awaitedTurnLanded(conversation, NO_TURN_CHANGES) } : {}),
    trashed,
    startReason: conversation.startReason,
    endReason: conversation.endReason,
    launch: conversation.launchProfile ? { profileId: conversation.launchProfile.id, permissionMode: conversation.launchProfile.permissionMode ?? null } : null,
    handoff: conversation.handoff ?? null,
  }));
}

/** A session's event as it touches its conversations. */
export function conversationsChangeOf(sessionId: string, event: sessionStream.SessionEvent): ModuleConversationsChange {
  if (event.type === 'deleted') return { sessionId, type: 'deleted' };
  const { session } = event;
  return {
    sessionId,
    type: event.type,
    activeConversationId: session.activeConversationId ?? null,
    replyingConversationId: activeTurnPhase(session) === 'replying' ? (session.activeConversationId ?? null) : null,
    fingerprints: Object.fromEntries((session.conversations ?? []).map((conversation) => [conversation.id, turnsFingerprint(conversation.turns)])),
  };
}

/** All of the port but `places`, whose reader (upstream/) uses this folder: wiring.ts adds it. */
export function moduleConversations(): Omit<NonNullable<ModuleHost['conversations']>, 'places'> {
  return {
    async list() {
      return (await registry.listAllSessions()).flatMap(conversationsOf);
    },
    async ofSession(sessionId) {
      const session = await registry.getSession(sessionId);
      return session ? conversationsOf(session) : null;
    },
    async get(sessionId, conversationId) {
      const session = await registry.getSessionRecord(sessionId);
      return (session && conversationsOf(session).find((conversation) => conversation.conversationId === conversationId)) ?? null;
    },
    async recordHandoff(sessionId, conversationId, handoff) {
      return !!(await registry.updateConversation(sessionId, conversationId, { handoff }));
    },
    onChanged(listener) {
      return sessionStream.observeAll((sessionId, event) => listener(conversationsChangeOf(sessionId, event)));
    },
  };
}

/** A folder's remote for matching projects across hosts: origin's, else the first; null (logged) when git can't say. */
async function remoteOf(folder: string): Promise<string | null> {
  try {
    const remotes = await readRemotes(folder);
    return (remotes?.find((remote) => remote.name === 'origin') ?? remotes?.[0])?.url ?? null;
  } catch (error) {
    console.warn(`[dialogue-archive] dialogue_remote_unreadable: ${folder}`, error instanceof Error ? error.message : error);
    return null;
  }
}

const historyDeps: DialogueHistoryDeps = {
  dialogueRoot: DIALOGUE_ROOT,
  peersDir: DIALOGUE_PEERS_DIR,
  projects: listProjects,
  sessions: registry.listAllSessions,
  remoteOf,
};

export const moduleDialogue: NonNullable<ModuleHost['dialogue']> = {
  host: ARCHIVE_HOST,
  fileBeside: (conversation, suffix) => dialogueFile({ tmuxName: conversation.tmuxName }, { id: conversation.conversationId, provider: conversation.provider }, suffix),
  async history(projectId) {
    const { conversations, unmatched, droppedTurns } = await projectHistory(projectId, historyDeps);
    return { conversations, unmatched, droppedTurns };
  },
  shared: {
    files: () => listSharedFiles(DIALOGUE_ROOT),
    read: (relative, maxBytes) => readSharedFile(DIALOGUE_ROOT, relative, maxBytes),
    describe: () => describeShared({ projects: listAllProjects, sessions: registry.listAllSessions, remoteOf }),
  },
  peersDir: DIALOGUE_PEERS_DIR,
};
