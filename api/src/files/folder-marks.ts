import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { FolderInfo, FolderMarks } from '../contract/fs.js';
import { FOLDER_INFO_WORKTREES } from '../contract/fs.js';
import { projectFolders, projectOfFolder } from '../contract/projectFolders.js';
import { WORKTREE_LIST_TTL_MS, projectRoots } from './project-roots.js';
import * as projectStore from '../project-store/index.js';
import { listSessions } from '../registry/index.js';
import { protectedFolders } from '../host-platform/protected-folders.js';
import { sessionName } from '../contract/sessionName.js';
import { branchOf, childRepoCount, gitDiskOnDisk, repoTopOf, worktreeOfGitFile, type GitDisk } from './repo-facts.js';

// What a folder is to someone writing code (contract/fs.ts FolderMarks,
// capability filesystem_marks; docs/specs/folders.md「資料夾選取」): the marks
// on a listing's folders (GET /fs, the host's files' list through the module
// host's files.folderMarks) and one folder's info (GET /fs/info).
// - A listing pays one stat a folder (its `.git`), a small read of a
//   repo's HEAD (its branch) and of a `.git` file (a worktree's, a
//   submodule's), a stat a folder up from the listed one (the top of the
//   repo it is in), and for a folder in no repo one read of its subfolders
//   and a stat each (how many repos it holds); never git (repo-facts.ts,
//   the one reading of `.git`). Not inside a
//   folder the system guards unless the listing is in it already (a stat
//   there could ask someone at the machine), and given up after
//   MARKS_BUDGET_MS: the rows show without marks rather than late.
// - The projects' folders are the one list of project roots
//   (project-roots.ts, ADR 0061), kept for WORKTREE_LIST_TTL_MS as it keeps
//   its own; the sessions are the registry's, by the folder they started in.
// - Info runs git for the one folder asked about (repoInfo, currentBranch,
//   changedCount, listWorktrees: the git view's own readers), each given
//   INFO_BUDGET_MS: a reader still running then counts as unknown (null, no
//   worktrees; no repo when even where it is wasn't found), so a huge repo or
//   a slow disk never holds the picker's info — what was found is said
//   (2026-12-12, Q-T1181「慢的資訊晚一點出現就好」).

export const MARKS_BUDGET_MS = 1500;
/** More folders than this in one listing: the rest go without marks. */
export const MARKS_MAX_ENTRIES = 3000;
/** How long one folder's info waits on each git reader before saying it doesn't know. */
export const INFO_BUDGET_MS = 3000;

/** `work`'s value, or `unknown` once INFO_BUDGET_MS has passed or it failed (the work itself left to finish). */
function inBudget<T>(work: Promise<T>, unknown: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(unknown), INFO_BUDGET_MS); });
  return Promise.race([work.catch(() => unknown), late]).finally(() => clearTimeout(timer));
}

export type MarkedSession = { id: string; cwd: string; lastAt: string; name: string };

export type FolderMarksDeps = GitDisk & {
  /** Every project folder, its realpath to the project's id (of two sharing one, by contract/projectFolders.ts's rule). */
  projectRoots(): Promise<ReadonlyMap<string, string>>;
  /** The sessions not in the trash, by the folder they started in. */
  sessions(): Promise<readonly MarkedSession[]>;
  realpath(target: string): Promise<string | null>;
  /** The guarded folder `target` is (in), or null (host-platform/protected-folders.ts). */
  guardedFolderOf(target: string): string | null;
  now(): number;
};

type Cached<T> = { at: number; value: Promise<T> };

export type FolderMarker = {
  /** Marks for these folders of the listed one, by path; a folder with none is left out. */
  marks(listed: string, folders: readonly string[]): Promise<Map<string, FolderMarks>>;
  info(folder: string, read: InfoReaders): Promise<FolderInfo>;
};

/** The git readers info uses (git/repo-reader.ts, git/worktree.ts), passed in so a test needs no repo. */
export type InfoReaders = {
  repoInfo(folder: string): Promise<{ toplevel: string } | null>;
  currentBranch(folder: string): Promise<string | null>;
  changedCount(folder: string): Promise<number>;
  listWorktrees(folder: string): Promise<{ path: string; branch: string | null; bare: boolean; prunable: boolean }[]>;
};

export function createFolderMarker(deps: FolderMarksDeps): FolderMarker {
  let roots: Cached<ReadonlyMap<string, string>> | null = null;
  const realCwds = new Map<string, Cached<string | null>>();

  function projectRootMap(): Promise<ReadonlyMap<string, string>> {
    const now = deps.now();
    if (roots && now - roots.at < WORKTREE_LIST_TTL_MS) return roots.value;
    const value = deps.projectRoots().catch(() => new Map<string, string>());
    roots = { at: now, value };
    return value;
  }

  function realCwd(cwd: string): Promise<string | null> {
    const now = deps.now();
    const hit = realCwds.get(cwd);
    if (hit && now - hit.at < WORKTREE_LIST_TTL_MS) return hit.value;
    const value = deps.realpath(cwd).then((found) => found ?? path.resolve(cwd));
    realCwds.set(cwd, { at: now, value });
    return value;
  }

  /** The sessions by the realpath of where they started. */
  async function sessionsByFolder(): Promise<Map<string, MarkedSession[]>> {
    const byFolder = new Map<string, MarkedSession[]>();
    let sessions: readonly MarkedSession[];
    try { sessions = await deps.sessions(); } catch { return byFolder; }
    const located = await Promise.all(sessions.map(async (session) => ({ session, at: await realCwd(session.cwd) })));
    for (const { session, at } of located) {
      if (!at) continue;
      const list = byFolder.get(at) ?? [];
      list.push(session);
      byFolder.set(at, list);
    }
    return byFolder;
  }

  function sessionsMark(list: readonly MarkedSession[] | undefined): { count: number; lastAt: string; latest: MarkedSession } | null {
    if (!list?.length) return null;
    const latest = list.reduce((best, session) => (Date.parse(session.lastAt) > Date.parse(best.lastAt) ? session : best));
    return { count: list.length, lastAt: latest.lastAt, latest };
  }

  /** Inside a guarded folder the listing isn't in: a stat there may ask someone at the machine. */
  const offLimits = (listedGuard: string | null) => (folder: string) => {
    const guard = deps.guardedFolderOf(folder);
    return guard !== null && guard !== listedGuard;
  };

  async function repoMark(listedGuard: string | null, folder: string): Promise<FolderMarks['repo'] | null> {
    if (offLimits(listedGuard)(folder)) return null;
    const kind = await deps.gitEntry(folder);
    if (kind !== 'dir' && kind !== 'file') return null;
    const branch = await branchOf(deps, folder, kind);
    const worktreeOf = kind === 'file' ? worktreeOfGitFile(await deps.readGitFile(folder).catch(() => ''), folder) : null;
    return { ...(worktreeOf ? { worktreeOf } : {}), ...(branch ? { branch } : {}) };
  }

  async function marks(listed: string, folders: readonly string[]): Promise<Map<string, FolderMarks>> {
    const found = new Map<string, FolderMarks>();
    const listedGuard = deps.guardedFolderOf(listed);
    let late = false;
    const work = (async () => {
      // The projects and sessions are kept by realpath: a folder is looked up
      // by the listed folder's (one realpath, not one a folder).
      const [rootMap, byFolder, realListed, listedTop] = await Promise.all([
        projectRootMap(), sessionsByFolder(), deps.realpath(listed), repoTopOf(deps, listed, offLimits(listedGuard)).catch(() => null),
      ]);
      const keyOf = (folder: string) => (realListed && path.dirname(folder) === listed ? path.join(realListed, path.basename(folder)) : folder);
      const shown = folders.slice(0, MARKS_MAX_ENTRIES);
      const outsideRepos: string[] = [];
      await Promise.all(shown.map(async (folder) => {
        const mark: FolderMarks = {};
        const repo = await repoMark(listedGuard, folder).catch(() => null);
        if (repo) mark.repo = repo;
        else if (listedTop && path.dirname(folder) === listed) mark.repoTop = listedTop;
        else if (!listedTop) outsideRepos.push(folder);
        const key = keyOf(folder);
        const projectId = rootMap.get(key);
        if (projectId) mark.project = { id: projectId };
        const ran = sessionsMark(byFolder.get(key));
        if (ran) mark.sessions = { count: ran.count, lastAt: ran.lastAt };
        if (mark.repo || mark.repoTop || mark.project || mark.sessions) found.set(folder, mark);
      }));
      // Then, as time allows, how many repos a folder in none holds (what
      // checkFolder warns a root about); a mark already found is replaced,
      // never changed, as a copy of it may have been sent.
      for (const folder of outsideRepos) {
        if (late) return;
        const count = await childRepoCount(deps, folder, offLimits(listedGuard)).catch(() => null);
        if (late || !count) continue;
        found.set(folder, { ...found.get(folder), childRepos: count });
      }
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = new Promise<void>((resolve) => { timer = setTimeout(resolve, MARKS_BUDGET_MS); });
    try {
      await Promise.race([work.catch(() => {}), budget]);
    } finally {
      clearTimeout(timer);
      late = true;
    }
    // Late: what was found by now (a copy, so nothing is added after it is sent).
    return new Map(found);
  }

  async function info(folder: string, read: InfoReaders): Promise<FolderInfo> {
    const at = (await deps.realpath(folder)) ?? folder;
    const [rootMap, byFolder] = await Promise.all([projectRootMap(), sessionsByFolder()]);
    const projectId = rootMap.get(at);
    const ran = sessionsMark(byFolder.get(at));
    let repo: FolderInfo['repo'] = null;
    const top = await inBudget(read.repoInfo(at), null);
    if (top) {
      const [branch, changes, listed, gitFile] = await Promise.all([
        inBudget(read.currentBranch(top.toplevel), null),
        inBudget<number | null>(read.changedCount(top.toplevel), null),
        inBudget(read.listWorktrees(top.toplevel), []),
        deps.gitEntry(top.toplevel).then((kind) => (kind === 'file' ? deps.readGitFile(top.toplevel) : '')).catch(() => ''),
      ]);
      const own = (await deps.realpath(top.toplevel)) ?? top.toplevel;
      const worktrees = await Promise.all(listed
        .filter((entry) => !entry.bare && !entry.prunable)
        .slice(0, FOLDER_INFO_WORKTREES)
        .map(async (entry) => ({ path: entry.path, branch: entry.branch, current: ((await deps.realpath(entry.path)) ?? entry.path) === own })));
      repo = { top: top.toplevel, branch, changes, worktreeOf: gitFile ? worktreeOfGitFile(gitFile, top.toplevel) : null, worktrees };
    }
    return {
      path: at,
      repo,
      project: projectId ? { id: projectId } : null,
      sessions: ran ? { count: ran.count, lastAt: ran.lastAt, latest: { id: ran.latest.id, name: ran.latest.name } } : null,
    };
  }

  return { marks, info };
}

// This host's: the projects' roots, the registry's sessions, the disk.
let shared: FolderMarker | null = null;

/** The backend's one marker (its caches shared by GET /fs, /fs/info and the host's files). */
export function folderMarker(): FolderMarker {
  if (shared) return shared;
  shared = createFolderMarker({
    async projectRoots() {
      // Each project by the realpaths of its folders: its root, the rest
      // (related folders, spawn and other worktrees) as related ones.
      const projects = (await projectStore.listProjects()).filter((project) => !project.deletedAt);
      const real = async (target: string) => (await realpath(target).catch(() => null)) ?? target;
      const located = await Promise.all(projects.map(async (project) => {
        const roots = await projectRoots(project.id).catch(() => []);
        const root = project.root !== null ? await real(project.root) : null;
        const links = await Promise.all(roots.filter((entry) => entry.path !== project.root).map(async (entry) => ({ path: await real(entry.path) })));
        return { id: project.id, root, links };
      }));
      const map = new Map<string, string>();
      for (const folder of new Set(located.flatMap((project) => projectFolders(project).map((entry) => entry.path)))) {
        const owner = projectOfFolder(located, folder);
        if (owner) map.set(folder, owner.id);
      }
      return map;
    },
    async sessions() {
      const names = new Map((await projectStore.listProjects()).map((project) => [project.id, project.name]));
      return (await listSessions()).map((session) => ({
        id: session.id,
        cwd: session.cwd,
        lastAt: session.lastUserMessageAt ?? session.createdAt,
        name: sessionName(session, names.get(session.projectId) ?? null),
      }));
    },
    ...gitDiskOnDisk,
    realpath: (target) => realpath(target).catch(() => null),
    guardedFolderOf: (target) => protectedFolders().folderOf(target),
    now: Date.now,
  });
  return shared;
}
