import { randomUUID } from 'node:crypto';
import { PROJECTS_PATH } from '../config.js';
import { INBOX_PROJECT_ID, projectNameKey, type RelatedFolder } from '../contract/projects.js';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { PROJECTS_FILE_VERSION, fromV1, legacyPaths, migrateProjectsFile, projectsFileKind, type ProjectV1, type ProjectsFileV2, type StoredProjectV2 } from './migration.js';

// A project (docs/plans/project-roots.md B1): a name, exactly one root
// folder and any number of related folders (`links`). Its sessions belong
// to it, not to a path: one may run outside its folders. `root` is null
// only for a project from before roots that had no folder (「根目錄需要確認」).
// Which project a folder belongs to is contract/projectFolders.ts's rule.
export type Project = {
  id: string; // uuid (randomUUID())
  name: string; // 使用者可見名稱，儲存時已 trim；不強制唯一（見下方「名稱不是唯一鍵」）
  createdAt: string; // ISO
  deletedAt: string | null; // 軟刪除時間戳，null = 存活
  root: string | null;
  links: RelatedFolder[];
  // 「維持目前的根目錄」: holds for this root only; a new root drops it.
  rootKept?: { path: string; at: string };
  nextSessionNumber: number;
};

// The inbox: the sessions that don't belong to any project. Not stored with the
// others — it always exists, has no tmux or folders, and can't be renamed or
// deleted — but it answers to getProject() like any project, so what
// takes a project's id works on it unchanged. Its name is never sent (it isn't in
// GET /projects): the app names it in the person's language by its id.
export { INBOX_PROJECT_ID };
const INBOX: Project = {
  id: INBOX_PROJECT_ID,
  name: INBOX_PROJECT_ID,
  createdAt: new Date(0).toISOString(),
  deletedAt: null,
  root: null,
  links: [],
  nextSessionNumber: 1,
};

// Same pattern as registry/index.ts: a single Map, loaded once, written through
// one serialized queue.
let projects = new Map<string, Project>();
// Projects stored before paths existed; filled once from their sessions
// (backfillPathsFromSessions) the first time registry/index.ts loads.
let needsPathBackfill = new Set<string>();
let needsSessionNumberBackfill = new Set<string>();
// How the file is written back: version 2; version 1 while its migration
// couldn't back it up (project-store/migration.ts: tried again at the
// next start, so nothing is rewritten without a backup); never when it is
// of a later version.
let format: 'v1' | 'v2' | 'newer' = 'v2';
let migration: Promise<unknown> | null = null;

function decodeStored(stored: readonly StoredProjectV2[]): Map<string, Project> {
  needsPathBackfill = new Set(stored.filter((p) => p.root === undefined).map((p) => p.id));
  needsSessionNumberBackfill = new Set(stored.filter((p) => p.nextSessionNumber === undefined).map((p) => p.id));
  return new Map(stored.map((p) => [p.id, { ...p, root: p.root ?? null, links: p.links ?? [], nextSessionNumber: p.nextSessionNumber ?? 1 }]));
}

const file = jsonFileStore<Map<string, Project>>({
  path: PROJECTS_PATH,
  empty: () => new Map(),
  decode: (raw) => {
    const kind = projectsFileKind(raw);
    if (kind === 'newer') {
      format = 'newer';
      return new Map();
    }
    format = kind === 'v1' ? 'v1' : 'v2';
    return decodeStored(kind === 'v1' ? (raw as ProjectV1[]).map(fromV1) : (raw as ProjectsFileV2).projects);
  },
  encode: (map): ProjectsFileV2 | ProjectV1[] => (format === 'v1'
    ? [...map.values()].map(({ root, links, rootKept: _kept, ...rest }) => ({ ...rest, paths: legacyPaths({ root, links, createdAt: rest.createdAt }) }))
    : { version: PROJECTS_FILE_VERSION, projects: [...map.values()] }),
});

async function ensureLoaded(): Promise<void> {
  // The file is moved to version 2 before it is first read (backed up first).
  migration ??= migrateProjectsFile().catch((err: unknown) => console.error('[projects] projects_migration_failed: projects.json left as it was', err));
  await migration;
  projects = await file.load();
}

async function persist(): Promise<void> {
  if (format === 'newer') {
    // Nothing is kept from a file this backend can't read: the change is undone too.
    projects.clear();
    throw Object.assign(new Error('projects.json is of a newer version; not overwritten'), { code: 'projects_file_newer' });
  }
  await file.save(projects);
}

// `root`: the folder it starts with (POST /projects checks it first,
// projects/writes.ts); none only for an app made before roots.
export async function createProject(name: string, root: string | null = null): Promise<Project> {
  await ensureLoaded();
  const project: Project = {
    id: randomUUID(),
    name: name.trim(),
    createdAt: new Date().toISOString(),
    deletedAt: null,
    root,
    links: [],
    nextSessionNumber: 1,
  };
  projects.set(project.id, project);
  await persist();
  return project;
}

/** Reserves a stable project-local display number, cycling from 100 to 1. */
export async function reserveSessionNumber(id: string): Promise<number | undefined> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null) return undefined;
  const next = current.nextSessionNumber;
  const number = next >= 1 && next <= 100 ? next : 1;
  projects.set(id, { ...current, nextSessionNumber: number === 100 ? 1 : number + 1 });
  await persist();
  return number;
}

/**
 * Gives back a number reserveSessionNumber just handed out, for a session
 * that was discarded before it ever really existed (sync/draftLaunch.ts)
 * — only while it is still the last one handed out, so a number reserved
 * since is never given twice. The check and the write happen in one
 * synchronous step. Whether it was given back.
 */
export async function releaseSessionNumber(id: string, number: number): Promise<boolean> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null) return false;
  if (current.nextSessionNumber !== (number >= 100 ? 1 : number + 1)) return false;
  projects.set(id, { ...current, nextSessionNumber: number });
  await persist();
  return true;
}

/** Seeds counters for projects upgraded from records without session numbers. */
export async function seedSessionNumbers(counts: Map<string, number>): Promise<void> {
  await ensureLoaded();
  let changed = false;
  for (const id of needsSessionNumberBackfill) {
    const current = projects.get(id);
    if (!current) continue;
    const count = counts.get(id) ?? 0;
    projects.set(id, { ...current, nextSessionNumber: (count % 100) + 1 });
    changed = true;
  }
  needsSessionNumberBackfill = new Set();
  if (changed) await persist();
}

// 找不到「或」已軟刪除都回傳 undefined —— 呼叫端不需要再自己檢查 deletedAt
export async function getProject(id: string): Promise<Project | undefined> {
  if (id === INBOX_PROJECT_ID) return INBOX;
  await ensureLoaded();
  const project = projects.get(id);
  if (!project || project.deletedAt !== null) return undefined;
  return project;
}

// 只回傳 deletedAt === null 的專案（不含收件匣）
export async function listProjects(): Promise<Project[]> {
  await ensureLoaded();
  return [...projects.values()].filter((p) => p.deletedAt === null);
}

// Every project, the soft-deleted ones too (not the inbox): what a paired
// host's copy ties old conversations to (dialogue/share.ts).
export async function listAllProjects(): Promise<Project[]> {
  await ensureLoaded();
  return [...projects.values()];
}

// 名稱照契約的 projectNameKey 比對（trim、大小寫不敏感），只在「存活」專案裡找
export async function findActiveProjectByName(name: string): Promise<Project | undefined> {
  await ensureLoaded();
  const key = projectNameKey(name);
  return [...projects.values()].find((p) => p.deletedAt === null && projectNameKey(p.name) === key);
}

// 找到就回傳既有的，找不到就 createProject(trimmedName) 後回傳
export async function resolveOrCreateProjectByName(name: string): Promise<Project> {
  const existing = await findActiveProjectByName(name);
  if (existing) return existing;
  return createProject(name.trim());
}

// 找不到/已刪除回傳 undefined；只改 name，不動 createdAt/deletedAt
export async function renameProject(id: string, name: string): Promise<Project | undefined> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null) return undefined;
  const updated: Project = { ...current, name: name.trim() };
  projects.set(id, updated);
  await persist();
  return updated;
}

// 只設定 deletedAt = new Date().toISOString()；找不到或已經是刪除狀態回傳 undefined
export async function softDeleteProject(id: string): Promise<Project | undefined> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null) return undefined;
  const updated: Project = { ...current, deletedAt: new Date().toISOString() };
  projects.set(id, updated);
  await persist();
  return updated;
}

/**
 * Drops a project outright (not to the trash), for one made only for a
 * session that was then discarded (sync/draftLaunch.ts): only while it
 * has no folders and no session number is still out (the caller has
 * checked it has no sessions). Whether it was dropped.
 */
export async function discardProject(id: string): Promise<boolean> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || id === INBOX_PROJECT_ID || current.root !== null || current.links.length > 0 || current.nextSessionNumber !== 1) return false;
  projects.delete(id);
  await persist();
  return true;
}

// The folder changes below all go through here: a live, non-inbox project,
// updated and persisted, or undefined when there is no such project.
async function updateFolders(id: string, change: (project: Project) => Pick<Project, 'root' | 'links'>): Promise<Project | undefined> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null) return undefined;
  const folders = change(current);
  const updated: Project = { ...current, ...folders };
  if (folders.root !== current.root) delete updated.rootKept;
  projects.set(id, updated);
  await persist();
  return updated;
}

const hasFolder = (project: Project, folder: string) => project.root === folder || project.links.some((link) => link.path === folder);

// Adds a folder: the root when the project has none, else a related one.
// Adding one it already has changes nothing.
export async function addProjectPath(id: string, folder: string): Promise<Project | undefined> {
  const project = await getProject(id);
  if (project && hasFolder(project, folder)) return project;
  return updateFolders(id, ({ root, links }) => (root === null ? { root: folder, links } : { root, links: [...links, { path: folder, addedAt: new Date().toISOString() }] }));
}

// Removing the root hands it to the earliest related folder left (none
// left: no root). The tmux sessions already there stay where they are.
export async function removeProjectPath(id: string, folder: string): Promise<Project | undefined> {
  return updateFolders(id, ({ root, links }) => {
    if (root !== folder) return { root, links: links.filter((link) => link.path !== folder) };
    const earliest = links.reduce<RelatedFolder | null>((a, b) => (a === null || b.addedAt < a.addedAt ? b : a), null);
    return { root: earliest?.path ?? null, links: links.filter((link) => link !== earliest) };
  });
}

// Makes one of its related folders the root; the root it had becomes a
// related folder. undefined also when the folder isn't one of the project's.
export async function setPrimaryProjectPath(id: string, folder: string): Promise<Project | undefined> {
  const project = await getProject(id);
  if (!project || !hasFolder(project, folder)) return undefined;
  if (project.root === folder) return project;
  return updateFolders(id, ({ root, links }) => ({
    root: folder,
    links: [...links.filter((link) => link.path !== folder), ...(root !== null ? [{ path: root, addedAt: new Date().toISOString() }] : [])],
  }));
}

// A related folder added, as a new one (taken back and added again: a fresh
// addedAt). The caller has checked it isn't the root or one already there.
export async function addLink(id: string, folder: string): Promise<Project | undefined> {
  return updateFolders(id, ({ root, links }) => ({ root, links: [...links.filter((link) => link.path !== folder), { path: folder, addedAt: new Date().toISOString() }] }));
}

// A related folder taken out; the folder itself and the sessions opened
// there stay as they are (they still belong to the project).
export async function removeLink(id: string, folder: string): Promise<Project | undefined> {
  return updateFolders(id, ({ root, links }) => ({ root, links: links.filter((link) => link.path !== folder) }));
}

// 「維持目前的根目錄」: the root as it is now isn't asked about again
// (projects/dto.ts rootCheckOf); a new root drops it.
export async function keepRoot(id: string): Promise<Project | undefined> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null || current.root === null) return undefined;
  const updated: Project = { ...current, rootKept: { path: current.root, at: new Date().toISOString() } };
  projects.set(id, updated);
  await persist();
  return updated;
}

/**
 * A folder moved or renamed (relocation/, ADR 0102): every project's root
 * and related folders in it (deleted projects' too, should one come back)
 * put where `map` says, in one write; a related folder that lands on the
 * root, or on another related one, is kept once. How many folders change;
 * `write` false only counts.
 */
export async function relocateProjectPaths(map: (p: string) => string | null, write: boolean): Promise<number> {
  await ensureLoaded();
  let count = 0;
  const changed: Project[] = [];
  for (const project of projects.values()) {
    const movedRoot = project.root !== null ? map(project.root) : null;
    const movedLinks = project.links.map((link) => map(link.path));
    if (movedRoot === null && movedLinks.every((moved) => moved === null)) continue;
    count += (movedRoot !== null ? 1 : 0) + movedLinks.filter((moved) => moved !== null).length;
    const root = movedRoot ?? project.root;
    const links: RelatedFolder[] = [];
    project.links.forEach((link, index) => {
      const at = movedLinks[index] ?? link.path;
      if (at !== root && !links.some((kept) => kept.path === at)) links.push({ ...link, path: at });
    });
    const updated: Project = { ...project, root, links };
    if (root !== project.root) delete updated.rootKept;
    changed.push(updated);
  }
  if (write && changed.length > 0) {
    for (const project of changed) projects.set(project.id, project);
    await persist();
  }
  return count;
}

/**
 * A project took another folder as its root (a reroot, relocation/, ADR
 * 0102 revision 2026-12-19): `to` becomes its root, out of its related
 * folders if it was one; 「維持目前的根目錄」 goes with the old root. Done
 * already (a retry) counts nothing; `from` null: a project with no root
 * yet takes one. A root that is neither `from` nor `to`
 * (changed in between) is refused, project_root_changed. How many
 * projects change; `write` false only counts.
 */
export async function rerootProject(id: string, from: string | null, to: string, write: boolean): Promise<number> {
  await ensureLoaded();
  const current = projects.get(id);
  if (!current || current.deletedAt !== null || current.root === to) return 0;
  if (current.root !== from) throw Object.assign(new Error('the project\'s root changed since the reroot began'), { code: 'project_root_changed' });
  if (write) await updateFolders(id, ({ links }) => ({ root: to, links: links.filter((link) => link.path !== to) }));
  return 1;
}

// One-time fill for projects stored before paths existed, from the tmux
// sessions already in them (in the order they were opened, the first one
// the root). Takes plain records so this module still knows nothing about
// sessions.
export async function backfillPathsFromSessions(sessions: { projectId: string; cwd: string; createdAt: string }[]): Promise<void> {
  await ensureLoaded();
  if (needsPathBackfill.size === 0) return;
  const pending = needsPathBackfill;
  needsPathBackfill = new Set();
  const opened = [...sessions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const id of pending) {
    const current = projects.get(id);
    if (!current) continue;
    let root: string | null = null;
    const links: RelatedFolder[] = [];
    for (const session of opened) {
      if (session.projectId !== id || session.cwd === root || links.some((link) => link.path === session.cwd)) continue;
      if (root === null) root = session.cwd;
      else links.push({ path: session.cwd, addedAt: session.createdAt });
    }
    projects.set(id, { ...current, root, links });
  }
  await persist();
}

export function __resetForTests(): void {
  projects = new Map();
  format = 'v2';
  migration = null;
  needsPathBackfill = new Set();
  needsSessionNumberBackfill = new Set();
  file.reset();
}
