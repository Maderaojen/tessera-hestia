import type { ProjectFoldersLike } from '../contract/projectFolders.js';
import { closestFolder, projectOfFolder } from '../contract/projectFolders.js';
import { dedupeTurnsAcrossRecords } from '../contract/dialogueArchive.js';
import { normalizeGitRemote } from '../contract/gitRemote.js';
import {
  emptyProblems, listArchiveFiles, listPeerCopies, readArchivedConversation,
  type ArchivedConversation, type ArchiveProblems, type PeerManifest,
} from './archive.js';

// A project's archived conversations from every host: this host's archive
// and the read-only copies of other hosts' (docs/specs/peer-dialogue.md
// 「後端怎麼讀」), for the backend's analysis only — what a module reads
// through ModuleHost.dialogue.history (module-host/conversations.ts). None
// of it is a session: the conversation lists, search and every port that
// reads the registry stay this host's own.
//
// Which project a conversation is of:
// - this host's: the project id its rows name, else the session the
//   registry knows by its tmux, else the project holding its folder;
// - a peer's: the peer's project the same way (its rows, else peer.json's
//   folders by tmux, else the one project peer.json's folders name for the
//   same folder — a project whose root moved since — else the peer's
//   project holding its folder), and then
//   ours by the normalized git remote of the project's root
//   (contract/gitRemote.ts). No remote on either side, no match.
// What can't be tied to any project is counted (`unmatched`), never
// guessed. A turn kept in two records is given once
// (contract/dialogueArchive.ts dedupeTurnsAcrossRecords).

export type HistoryConversation = Omit<ArchivedConversation, 'recordedProjectId' | 'cwd'>;

export type DialogueHistory = {
  /** Oldest first by their first turn. */
  conversations: HistoryConversation[];
  /** Conversations (on any host) not tied to a project. */
  unmatched: number;
  /** Turns left out as already in an older record. */
  droppedTurns: number;
  problems: ArchiveProblems;
};

export type DialogueHistoryDeps = {
  dialogueRoot: string;
  /** null: no peers' copies are read. */
  peersDir: string | null;
  /** This host's projects, the deleted ones too. */
  projects(): Promise<ProjectFoldersLike[]>;
  /** This host's sessions by tmux, the trash's too. */
  sessions(): Promise<{ tmuxName: string; projectId?: string | null }[]>;
  /** A folder's git remote (origin's, else the first); null when there is none or it can't be read. */
  remoteOf(folder: string): Promise<string | null>;
};

function peerProjectOf(conversation: ArchivedConversation, manifest: PeerManifest): PeerManifest['projects'][number] | null {
  const byId = (id: string | null | undefined) => (id ? manifest.projects.find((project) => project.id === id) ?? null : null);
  const folder = conversation.tmuxName ? manifest.folders[conversation.tmuxName] : undefined;
  const named = byId(conversation.recordedProjectId) ?? byId(folder?.projectId);
  if (named) return named;
  const cwd = folder?.cwd ?? conversation.cwd;
  if (!cwd) return null;
  // The peer's own record of that folder: other tmuxes there named one project (and only one).
  const known = new Set(Object.values(manifest.folders).filter((one) => one.cwd === cwd && one.projectId).map((one) => one.projectId));
  if (known.size === 1) {
    const recorded = byId([...known][0]);
    if (recorded) return recorded;
  }
  const roots = manifest.projects.flatMap((project) => (project.path ? [project.path] : []));
  const closest = closestFolder(roots, cwd);
  return closest ? manifest.projects.find((project) => project.path === closest) ?? null : null;
}

/** `projectId`'s archived conversations from this host and every peer's copy. */
export async function projectHistory(projectId: string, deps: DialogueHistoryDeps): Promise<DialogueHistory> {
  const problems = emptyProblems();
  const projects = await deps.projects();
  const project = projects.find((one) => one.id === projectId) ?? null;
  const remoteOf = async (folder: string | null) => (folder ? normalizeGitRemote((await deps.remoteOf(folder)) ?? '') : null);
  const wantedRemote = await remoteOf(project?.root ?? null);
  const sessionProject = new Map((await deps.sessions()).map((session) => [session.tmuxName, session.projectId ?? null]));
  let unmatched = 0;
  const found: ArchivedConversation[] = [];

  for (const file of await listArchiveFiles(deps.dialogueRoot, null, problems)) {
    const conversation = await readArchivedConversation(file, problems);
    if (!conversation) continue;
    const owner = conversation.recordedProjectId
      ?? (conversation.tmuxName ? sessionProject.get(conversation.tmuxName) ?? null : null)
      ?? (conversation.cwd ? projectOfFolder(projects, conversation.cwd)?.id ?? null : null);
    if (!owner) unmatched += 1;
    else if (owner === projectId) found.push(conversation);
  }

  if (deps.peersDir) {
    for (const { manifest, files } of await listPeerCopies(deps.peersDir, problems)) {
      for (const file of files) {
        const conversation = await readArchivedConversation(file, problems);
        if (!conversation) continue;
        const remote = peerProjectOf(conversation, manifest)?.remote ?? null;
        if (!remote) unmatched += 1;
        else if (wantedRemote && remote === wantedRemote) found.push(conversation);
      }
    }
  }

  const { records, dropped } = dedupeTurnsAcrossRecords(found);
  return {
    conversations: records.map(({ recordedProjectId: _project, cwd: _cwd, ...rest }) => rest),
    unmatched,
    droppedTurns: dropped,
    problems,
  };
}
