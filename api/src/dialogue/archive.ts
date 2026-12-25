import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { archiveTurns, parseArchiveText, withoutLegacyPrefix } from '../contract/dialogueArchive.js';
import { normalizeGitRemote } from '../contract/gitRemote.js';
import { hostId } from '../contract/hosts.js';
import type { Turn } from '../contract/sessions.js';

// Reading Hestia's archive of conversations back, this host's and the
// read-only copies of other hosts' (docs/specs/peer-dialogue.md 「後端怎麼
// 讀」): the one walk over the archive's folders and the one reader of a
// peer's peer.json. Only reads; the writers are dialogue/store.ts (this
// host's own folder) and nothing at all for the copies. What a row is:
// contract/dialogueArchive.ts. Which project a conversation is of:
// dialogue/history.ts.
//
// The layouts under a root, `<host>/` first (the host it was written on):
//   <provider>/<tmux>/<conversation>.jsonl   the current one (names encodeURIComponent'd)
//   <provider>/<tmux>.jsonl                  the oldest: one file a tmux, `fabrica-<id>` for the oldest of all
//   <session uuid>/<conversation>.jsonl      before the provider folder (sync/dialogue-reconciliation.ts moves them)
// Anything else (a recap's .recap.json, a dotfile, deeper folders) is not
// an archive. A folder or file that can't be read is skipped with a fixed
// code in the log; it never stops the others.
//
// Removing it: with the peer copies gone (the spec's 移除方式) it reads this
// host's archive alone; nothing else depends on the copies.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where an archive file is, read from its path. */
export type ArchiveFile = {
  file: string;
  /** The peer whose copy holds it (its folder name under dialogue-peers/); null for this host's own. */
  peer: string | null;
  /** The host folder it is under, as written. */
  archiveHost: string;
  provider: string | null;
  tmuxName: string | null;
  sessionId: string | null;
  /** The conversation's id as its file names it (the oldest's: the tmux, without `fabrica-`). */
  fileId: string;
};

/** One archived conversation, read. */
export type ArchivedConversation = {
  peer: string | null;
  /** The host it was archived on (hostId: short, lower case). */
  host: string;
  sessionId: string;
  tmuxName: string | null;
  conversationId: string;
  provider: string | null;
  cwd: string | null;
  /** The project id its rows name (the archiving host's own id); null in rows from before ids were written. */
  recordedProjectId: string | null;
  turns: Turn[];
};

/** A peer's peer.json, version 1. */
export type PeerManifest = {
  peer: string;
  pulledAt: string | null;
  projects: { id: string; name: string; path: string | null; remote: string | null; deletedAt: string | null }[];
  folders: Record<string, { projectId?: string; cwd?: string }>;
};

/** What a read skipped, counted (each also logged once with its code). */
export type ArchiveProblems = { unreadable: number; malformedRows: number; invalidPeers: number };

export const emptyProblems = (): ArchiveProblems => ({ unreadable: 0, malformedRows: 0, invalidPeers: 0 });

function warn(code: string, detail: string): void {
  console.warn(`[dialogue-archive] ${code}: ${detail}`);
}

const decode = (name: string) => {
  try { return decodeURIComponent(name); } catch { return name; }
};

async function entriesOf(dir: string, problems: ArchiveProblems): Promise<{ name: string; dir: boolean }[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isFile()))
      .map((entry) => ({ name: entry.name, dir: entry.isDirectory() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    problems.unreadable += 1;
    warn('dialogue_archive_unreadable', `${dir} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    return [];
  }
}

const isArchive = (name: string) => name.endsWith('.jsonl');
const idOf = (name: string) => decode(name.slice(0, -'.jsonl'.length));

/** Every archive file under one root (`<root>/<host>/…`), in path order. A missing root has none. */
export async function listArchiveFiles(root: string, peer: string | null, problems: ArchiveProblems = emptyProblems()): Promise<ArchiveFile[]> {
  const out: ArchiveFile[] = [];
  for (const host of await entriesOf(root, problems)) {
    if (!host.dir) continue;
    const hostDir = path.join(root, host.name);
    for (const second of await entriesOf(hostDir, problems)) {
      if (!second.dir) continue;
      const secondDir = path.join(hostDir, second.name);
      const sessionLayout = UUID.test(second.name);
      for (const third of await entriesOf(secondDir, problems)) {
        const thirdPath = path.join(secondDir, third.name);
        const base = { peer, archiveHost: host.name };
        if (!third.dir) {
          if (!isArchive(third.name)) continue;
          out.push(sessionLayout
            ? { ...base, file: thirdPath, provider: null, tmuxName: null, sessionId: second.name, fileId: idOf(third.name) }
            : { ...base, file: thirdPath, provider: second.name, tmuxName: idOf(third.name), sessionId: null, fileId: withoutLegacyPrefix(idOf(third.name)) });
          continue;
        }
        if (sessionLayout) continue;
        for (const fourth of await entriesOf(thirdPath, problems)) {
          if (fourth.dir || !isArchive(fourth.name)) continue;
          out.push({ ...base, file: path.join(thirdPath, fourth.name), provider: second.name, tmuxName: decode(third.name), sessionId: null, fileId: idOf(fourth.name) });
        }
      }
    }
  }
  return out;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** One file as a conversation; null when it can't be read or holds no turn. */
export async function readArchivedConversation(entry: ArchiveFile, problems: ArchiveProblems = emptyProblems()): Promise<ArchivedConversation | null> {
  let content: string;
  try {
    content = await readFile(entry.file, 'utf8');
  } catch (error) {
    problems.unreadable += 1;
    warn('dialogue_archive_unreadable', `${entry.file} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    return null;
  }
  const { rows, malformed } = parseArchiveText(content);
  if (malformed) {
    problems.malformedRows += malformed;
    warn('dialogue_archive_malformed_rows', `${entry.file}: ${malformed} row(s) skipped`);
  }
  const turns = archiveTurns(rows);
  if (!turns.length) return null;
  const first = rows[0]!;
  const sessionId = text(first.sessionId) ?? entry.sessionId ?? withoutLegacyPrefix(entry.tmuxName ?? entry.fileId);
  return {
    peer: entry.peer,
    host: hostId(entry.archiveHost),
    sessionId,
    tmuxName: entry.tmuxName ?? text(first.tmuxName),
    conversationId: text(first.conversationId) ?? entry.fileId,
    provider: entry.provider ?? text(first.provider),
    cwd: text(first.cwd),
    recordedProjectId: rows.map((row) => text(row.projectId)).find((id) => id !== null) ?? null,
    turns,
  };
}

function readManifest(value: unknown, peer: string): PeerManifest | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || !Array.isArray(raw.projects)) return null;
  const projects: PeerManifest['projects'] = [];
  for (const one of raw.projects as unknown[]) {
    if (!one || typeof one !== 'object') return null;
    const project = one as Record<string, unknown>;
    const id = text(project.id);
    if (!id) return null;
    const remote = text(project.remote);
    projects.push({
      id, name: text(project.name) ?? id, path: text(project.path),
      remote: remote ? normalizeGitRemote(remote) : null, deletedAt: text(project.deletedAt),
    });
  }
  const folders: PeerManifest['folders'] = {};
  if (raw.folders && typeof raw.folders === 'object' && !Array.isArray(raw.folders)) {
    for (const [tmux, where] of Object.entries(raw.folders as Record<string, unknown>)) {
      if (!where || typeof where !== 'object') continue;
      const projectId = text((where as Record<string, unknown>).projectId);
      const cwd = text((where as Record<string, unknown>).cwd);
      folders[tmux] = { ...(projectId ? { projectId } : {}), ...(cwd ? { cwd } : {}) };
    }
  }
  return { peer, pulledAt: text(raw.pulledAt), projects, folders };
}

/** A peer's copy: its manifest and archive files. */
export type PeerCopy = { manifest: PeerManifest; files: ArchiveFile[] };

/**
 * Every peer's copy under `peersDir` (`<peer>/peer.json`, `<peer>/dialogue/`).
 * A peer without a readable, valid peer.json is skipped whole (its
 * conversations can't be tied to a project) with the code
 * `dialogue_peer_manifest_invalid`.
 */
export async function listPeerCopies(peersDir: string, problems: ArchiveProblems = emptyProblems()): Promise<PeerCopy[]> {
  const out: PeerCopy[] = [];
  for (const entry of await entriesOf(peersDir, problems)) {
    if (!entry.dir) continue;
    const dir = path.join(peersDir, entry.name);
    let manifest: PeerManifest | null = null;
    try {
      const file = path.join(dir, 'peer.json');
      if ((await lstat(file)).isFile()) manifest = readManifest(JSON.parse(await readFile(file, 'utf8')), entry.name);
    } catch {
      manifest = null;
    }
    if (!manifest) {
      problems.invalidPeers += 1;
      warn('dialogue_peer_manifest_invalid', `${dir}: no valid peer.json, its copy is skipped`);
      continue;
    }
    out.push({ manifest, files: await listArchiveFiles(path.join(dir, 'dialogue'), entry.name, problems) });
  }
  return out;
}
