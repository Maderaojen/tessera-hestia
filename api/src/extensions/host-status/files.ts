import { lstat, readdir, statfs } from 'node:fs/promises';
import path from 'node:path';
import {
  CONVERSATION_FILES_KEEP_MS, CONVERSATION_FILES_LARGEST,
  type ConversationFileEntry, type ConversationFilePart, type ConversationFilesProject, type ConversationFilesReport,
} from '../../contract/hostStatusUsage.js';
import type { ModuleHost, ModuleSessionFiles } from '../../module-host/types.js';
import { namingOf } from './idle.js';

// 對話檔案 (Q-T1429): how much room each
// project's conversations take on this host, and of which kind — each
// conversation's CLI transcript (and the folder Claude Code keeps beside
// it), the files sent in (uploads), Hestia's own record of it. Where they
// are comes from the core (ModuleHost.sessions.files: the transcripts as
// bound, the uploads' folder), never guessed here. Counting reads every
// file's size, so it runs in the background: a look at the page answers at
// once with the last count (or `counting`), and starts a new one when that
// is older than CONVERSATION_FILES_KEEP_MS. Nothing runs while nobody looks.

/** A session's files, measured. */
export type SessionSizes = {
  session: ModuleSessionFiles;
  transcripts: { provider: string | null; bytes: number }[];
  uploads: number;
  records: number;
};

/** How big a file or a folder (all inside it) is; 0 for one that isn't there. Symbolic links aren't followed. */
export type Sizer = { file(file: string): Promise<number>; folder(folder: string): Promise<number> };

/** Every few files, the event loop gets a turn: a count of thousands of files mustn't hold the backend. */
const YIELD_EVERY = 64;
/** After a count failed, the next look counts again only this much later. */
const RETRY_MS = 60_000;

export function nodeSizer(): Sizer {
  let since = 0;
  const breathe = async () => {
    since += 1;
    if (since % YIELD_EVERY === 0) await new Promise((resolve) => setImmediate(resolve));
  };
  const file = async (target: string): Promise<number> => {
    await breathe();
    try {
      const stat = await lstat(target);
      return stat.isFile() ? stat.size : 0;
    } catch {
      return 0;
    }
  };
  const folder = async (target: string): Promise<number> => {
    let entries;
    try {
      entries = await readdir(target, { withFileTypes: true });
    } catch {
      return 0;
    }
    let total = 0;
    for (const entry of entries) {
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) total += await folder(full);
      else if (entry.isFile()) total += await file(full);
    }
    return total;
  };
  return { file, folder };
}

/** Each session's sizes; a file two sessions name (a conversation carried over) counted once. */
export async function measureSessions(sessions: readonly ModuleSessionFiles[], sizer: Sizer): Promise<SessionSizes[]> {
  const seen = new Set<string>();
  const once = (target: string) => {
    if (seen.has(target)) return false;
    seen.add(target);
    return true;
  };
  const measured: SessionSizes[] = [];
  for (const session of sessions) {
    const transcripts: SessionSizes['transcripts'] = [];
    for (const transcript of session.transcripts) {
      let bytes = once(transcript.file) ? await sizer.file(transcript.file) : 0;
      for (const folder of transcript.folders) if (once(folder)) bytes += await sizer.folder(folder);
      transcripts.push({ provider: transcript.provider, bytes });
    }
    const uploads = once(session.uploads) ? await sizer.folder(session.uploads) : 0;
    measured.push({ session, transcripts, uploads, records: session.recordBytes });
  }
  return measured;
}

function partKey(part: Pick<ConversationFilePart, 'kind' | 'provider'>): string {
  return `${part.kind}:${part.provider ?? ''}`;
}

/** Per project: its total, its kinds (biggest first), its biggest conversations; the biggest project first, empty ones left out. */
export function projectsOf(measured: readonly SessionSizes[], projects: readonly { id: string; name: string }[]): ConversationFilesProject[] {
  const names = new Map(projects.map((project) => [project.id, project.name]));
  type Gathered = { parts: Map<string, ConversationFilePart>; entries: ConversationFileEntry[]; bytes: number };
  const byProject = new Map<string, Gathered>();
  for (const { session, transcripts, uploads, records } of measured) {
    const id = names.has(session.projectId) ? session.projectId : '';
    const project: Gathered = byProject.get(id) ?? { parts: new Map(), entries: [], bytes: 0 };
    byProject.set(id, project);
    const add = (kind: ConversationFilePart['kind'], provider: string | null, bytes: number) => {
      if (bytes <= 0) return;
      const key = partKey({ kind, provider });
      const part = project.parts.get(key) ?? { kind, provider, bytes: 0 };
      part.bytes += bytes;
      project.parts.set(key, part);
    };
    for (const transcript of transcripts) add('transcript', transcript.provider, transcript.bytes);
    add('uploads', null, uploads);
    add('records', null, records);
    const bytes = transcripts.reduce((sum, transcript) => sum + transcript.bytes, 0) + uploads + records;
    project.bytes += bytes;
    project.entries.push({
      sessionId: session.id,
      naming: namingOf(session),
      bytes,
      lastActivityAt: session.lastActivityAt,
      trashed: session.trashed,
    });
  }
  return [...byProject.entries()]
    .filter(([, project]) => project.bytes > 0)
    .map(([id, project]) => ({
      id,
      name: id ? names.get(id) ?? null : null,
      conversations: project.entries.length,
      bytes: project.bytes,
      parts: [...project.parts.values()].sort((a, b) => b.bytes - a.bytes),
      largest: project.entries.sort((a, b) => b.bytes - a.bytes).slice(0, CONVERSATION_FILES_LARGEST),
    }))
    .sort((a, b) => b.bytes - a.bytes);
}

export type ConversationFilesDeps = {
  sessions: () => Promise<ModuleSessionFiles[]>;
  projects: () => Promise<{ id: string; name: string }[]>;
  /** Free room on the disk holding Hestia's data; null when unread. */
  diskAvailable: () => Promise<number | null>;
  sizer?: Sizer;
  now?: () => number;
  keepMs?: number;
};

export function hostConversationFilesDeps(host: Pick<ModuleHost, 'sessions' | 'projects' | 'stateDir'>): ConversationFilesDeps | null {
  const files = host.sessions.files;
  if (!files) return null;
  return {
    sessions: () => files(),
    projects: () => host.projects.list(),
    diskAvailable: async () => {
      try {
        const stats = await statfs(host.stateDir);
        return stats.bavail * stats.bsize;
      } catch {
        return null;
      }
    },
  };
}

export type ConversationFiles = { report(): ConversationFilesReport; /** The count under way (tests). */ counting(): Promise<void> | null };

export function createConversationFiles(deps: ConversationFilesDeps): ConversationFiles {
  const now = deps.now ?? Date.now;
  const keepMs = deps.keepMs ?? CONVERSATION_FILES_KEEP_MS;
  let kept: { at: number; projects: ConversationFilesProject[]; diskAvailableBytes: number | null } | null = null;
  // When the last count failed: tried again only after RETRY_MS, not on every look.
  let failedAt: number | null = null;
  let running: Promise<void> | null = null;

  const count = () => {
    running ??= (async () => {
      try {
        const [sessions, projects, diskAvailableBytes] = await Promise.all([deps.sessions(), deps.projects(), deps.diskAvailable()]);
        const measured = await measureSessions(sessions, deps.sizer ?? nodeSizer());
        kept = { at: now(), projects: projectsOf(measured, projects), diskAvailableBytes };
        failedAt = null;
      } catch (error) {
        console.error('[host-status] counting the conversation files failed', error);
        failedAt = now();
      }
    })().finally(() => { running = null; });
    return running;
  };

  return {
    report() {
      const due = !kept || now() - kept.at > keepMs;
      const waiting = failedAt !== null && now() - failedAt < RETRY_MS;
      if (!running && due && !waiting) void count();
      if (!kept) return { version: 1, state: running ? 'counting' : failedAt !== null ? 'failed' : 'counting', at: null, refreshing: false, bytes: 0, diskAvailableBytes: null, projects: [] };
      return {
        version: 1,
        state: 'ready',
        at: new Date(kept.at).toISOString(),
        refreshing: running !== null,
        bytes: kept.projects.reduce((sum, project) => sum + project.bytes, 0),
        diskAvailableBytes: kept.diskAvailableBytes,
        projects: kept.projects,
      };
    },
    counting: () => running,
  };
}
