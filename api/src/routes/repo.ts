import { realpath } from 'node:fs/promises';
import { Router, type Response } from 'express';
import { FileGuardError } from '@maderaojen/fs-guard';
import { z } from 'zod';
import type { RepoRoot, RepoRootsResponse, RepoWorktreesResponse } from '../contract/repo.js';
import * as projectStore from '../project-store/index.js';
import { isDeniedPath } from '../denied-paths/index.js';
import { RepoPathError, resolveInsideRoot, resolveProjectRoot } from '../files/repo-paths.js';
import { projectRoots, type ProjectRoot } from '../files/project-roots.js';
import { repoWorktrees } from '../spawn/worktrees.js';
import { readBranchLines } from '../spawn/branch-lines.js';
import { CommitNotFoundError, lastFetchAt, readCommit, readCompare, readDiff, readStatus, readWorkingState, repoInfo } from '../git/repo-reader.js';
import { readFileList } from '../git/repo-files.js';
import { FILE_HISTORY_PAGE_DEFAULT, FILE_HISTORY_PAGE_MAX, readFileHistory } from '../git/file-history.js';
import { BadCursorError, LOG_PAGE_DEFAULT, LOG_PAGE_MAX, RepoChangedError, localBranches, readLogPage } from '../git/repo-history.js';
import { GitError } from '../git/run.js';
import { listRepoDirectory, readCommittedFile, readWorkingFile } from '../files/repo-tree.js';
import { sessionTouchedFiles } from '../process/session-touched.js';
import * as registry from '../registry/index.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { requireLogin } from './login-guard.js';
import { readChangeScopes } from '../turn-changes/scopes.js';
import { SESSION_ID_MAX_CHARS } from '../contract/sessionId.js';

// A project's files and git, read-only (contract/repo.ts). Mounted under /projects next to the
// projects router; every call names one of the project's paths as `root`. Only the
// user's login may read them, never the local tool token a CLI holds (the
// same rule as routes/session-files.ts): an LLM in a tmux has its own shell.
export const repoRouter = Router();

function sendRepoError(res: Response, error: unknown): void {
  if (error instanceof RepoPathError) {
    if (error.code === 'project_not_found') sendError(res, 404, 'project_not_found', error.message);
    else if (error.code === 'root_unknown') sendError(res, 400, 'repo_root_unknown', error.message);
    else sendError(res, 404, 'folder_not_found', error.message);
    return;
  }
  if (error instanceof FileGuardError) {
    if (error.code === 'outside') sendError(res, 403, 'path_outside_project', 'path outside the project');
    else if (error.code === 'forbidden') sendError(res, 403, 'path_forbidden', error.message);
    else if (error.code === 'sensitive') sendError(res, 403, 'path_sensitive', error.message);
    else if (error.code === 'not_found') sendError(res, 404, 'path_not_found', error.message);
    else if (error.code === 'not_a_directory') sendError(res, 400, 'path_not_a_directory', error.message);
    else sendError(res, 400, 'invalid_request', error.message);
    return;
  }
  if (error instanceof CommitNotFoundError) {
    sendError(res, 404, 'commit_not_found', error.message);
    return;
  }
  if (error instanceof RepoChangedError) {
    sendError(res, 409, 'repo_changed', error.message);
    return;
  }
  if (error instanceof BadCursorError) {
    sendError(res, 400, 'invalid_request', error.message);
    return;
  }
  if (error instanceof GitError) {
    if (error.kind === 'not_repo') {
      sendError(res, 409, 'not_a_git_repo', 'not a git repository');
      return;
    }
    const reason = error.kind === 'failed' ? 'error' : error.kind;
    sendError(res, 502, 'git_failed', error.message || 'git failed', { reason });
    return;
  }
  throw error;
}

function rootBase(entry: ProjectRoot): Pick<RepoRoot, 'path' | 'primary' | 'spawn' | 'worktree'> {
  return { path: entry.path, primary: entry.primary, spawn: entry.spawn, worktree: entry.worktree ? { branch: entry.worktree.branch } : null };
}

// A project path or a spawn's worktree: its repo and changes, read now.
async function readRoot(entry: ProjectRoot): Promise<RepoRoot> {
  const base = rootBase(entry);
  let real: string;
  try {
    real = await realpath(entry.path);
  } catch {
    return { ...base, exists: false, repo: null, repoError: null };
  }
  try {
    const info = await repoInfo(real);
    if (!info) return { ...base, exists: true, repo: null, repoError: null };
    const [{ branch, files }, fetchedAt] = await Promise.all([readWorkingState(real, info.prefix), lastFetchAt(real)]);
    return { ...base, exists: true, repo: { toplevel: info.toplevel, prefix: info.prefix, branch, changedCount: files.length, lastFetchAt: fetchedAt }, repoError: null };
  } catch (error) {
    // One path's git trouble doesn't hide the others; no git at all does.
    if (!(error instanceof GitError) || error.kind === 'unavailable') throw error;
    return { ...base, exists: true, repo: null, repoError: error.kind === 'failed' || error.kind === 'not_repo' ? 'error' : error.kind };
  }
}

// Another worktree of a path's repo: what `git worktree list` said, no git
// status per worktree (a repo can have dozens); the chosen one's status is
// read by GET /repo/status as for any root.
function worktreeRoot(entry: ProjectRoot, worktree: NonNullable<ProjectRoot['worktree']>): RepoRoot {
  const { branch, head, detached, top, prefix } = worktree;
  return {
    ...rootBase(entry),
    exists: true,
    repo: {
      toplevel: top,
      prefix,
      branch: { head: detached ? null : branch, oid: head, detached, unborn: false, upstream: null, ahead: null, behind: null },
      changedCount: null,
      lastFetchAt: null,
    },
    repoError: null,
  };
}

repoRouter.get('/:id/repos', requireLogin, async (req, res) => {
  const project = await projectStore.getProject(req.params.id as string);
  if (!project || project.deletedAt) {
    sendError(res, 404, 'project_not_found', 'project not found');
    return;
  }
  try {
    // The project's own paths, its delegations' and branch lines' worktrees
    // still on this host, then its repos' other worktrees (files/project-roots.ts).
    const listed = await projectRoots(project.id);
    const roots = await Promise.all(listed.map((entry) => (entry.worktree ? worktreeRoot(entry, entry.worktree) : readRoot(entry))));
    const body: RepoRootsResponse = { roots };
    res.json(body);
  } catch (error) {
    sendRepoError(res, error);
  }
});

const rootQuery = z.object({ root: z.string().min(1) });

// A root that is a git work tree, or not_a_git_repo.
async function openRepo(projectId: string, root: string) {
  const { rootReal } = await resolveProjectRoot(projectId, root);
  const info = await repoInfo(rootReal);
  if (!info) throw new GitError('not_repo', 'not a git repository');
  return { rootReal, info };
}

repoRouter.get('/:id/repo/status', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, rootQuery, req.query);
  if (!parsed) return;
  try {
    const { rootReal, info } = await openRepo(req.params.id as string, parsed.root);
    res.json(await readStatus(rootReal, info, parsed.root));
  } catch (error) {
    sendRepoError(res, error);
  }
});

// Every worktree of the root's repo, Hestia's or not: what each is, never
// what is in it. Only those that are
// one of the roots read here say which root opens them.
repoRouter.get('/:id/repo/worktrees', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, rootQuery, req.query);
  if (!parsed) return;
  try {
    const projectId = req.params.id as string;
    const { rootReal } = await openRepo(projectId, parsed.root);
    const roots = (await projectRoots(projectId)).map((entry) => entry.path);
    const body: RepoWorktreesResponse = await repoWorktrees(rootReal, roots);
    res.json(body);
  } catch (error) {
    sendRepoError(res, error);
  }
});

// Down to 4 characters, git's own shortest: a revision someone asks to see, which git itself finds or refuses — not one to match against others (contract/commits.ts).
const SHA = z.string().regex(/^[0-9a-f]{4,64}$/i);

const RANGE = z.enum(['merge-base', 'direct']);

const diffQuery = z.object({
  root: z.string().min(1),
  path: z.string().min(1),
  orig: z.string().min(1).optional(),
  mode: z.enum(['worktree', 'staged', 'unstaged', 'commit', 'range']).default('worktree'),
  commit: SHA.optional(),
  // mode=range: two commits (shas only, each checked to be one).
  base: SHA.optional(),
  head: SHA.optional(),
  range: RANGE.default('merge-base'),
}).refine((query) => query.mode !== 'commit' || query.commit !== undefined, { message: 'commit is required for mode=commit' })
  .refine((query) => query.mode !== 'range' || (query.base !== undefined && query.head !== undefined), { message: 'base and head are required for mode=range' });

repoRouter.get('/:id/repo/diff', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, diffQuery, req.query);
  if (!parsed) return;
  const query = parsed;
  try {
    const { rootReal, info } = await openRepo(req.params.id as string, query.root);
    const target = await resolveInsideRoot(rootReal, query.path);
    const orig = query.orig === undefined ? null : await resolveInsideRoot(rootReal, query.orig);
    // An untracked folder keeps its trailing '/' (status lists it so).
    const relative = query.path.endsWith('/') ? `${target.relative}/` : target.relative;
    res.json(await readDiff(rootReal, info, {
      path: relative, orig: orig?.relative ?? null, mode: query.mode, commit: query.commit ?? null, exists: target.exists,
      base: query.base ?? null, head: query.head ?? null, range: query.range,
    }));
  } catch (error) {
    sendRepoError(res, error);
  }
});

const commitQuery = z.object({ root: z.string().min(1), sha: SHA });

repoRouter.get('/:id/repo/commit', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, commitQuery, req.query);
  if (!parsed) return;
  try {
    const { rootReal, info } = await openRepo(req.params.id as string, parsed.root);
    res.json(await readCommit(rootReal, info, parsed.sha));
  } catch (error) {
    sendRepoError(res, error);
  }
});

// The project's delegations and branch lines on this root's repo (the
// history's overview), and two commits compared (a whole line's work, or
// one line against another).
repoRouter.get('/:id/repo/branch-lines', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, rootQuery, req.query);
  if (!parsed) return;
  try {
    const projectId = req.params.id as string;
    const { rootReal } = await openRepo(projectId, parsed.root);
    res.json(await readBranchLines(projectId, rootReal));
  } catch (error) {
    sendRepoError(res, error);
  }
});

const compareQuery = z.object({ root: z.string().min(1), base: SHA, head: SHA, range: RANGE.default('merge-base') });

repoRouter.get('/:id/repo/compare', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, compareQuery, req.query);
  if (!parsed) return;
  const query = parsed;
  try {
    const { rootReal, info } = await openRepo(req.params.id as string, query.root);
    res.json(await readCompare(rootReal, info, query.base, query.head, query.range));
  } catch (error) {
    sendRepoError(res, error);
  }
});

// The file tree and a file's contents (phase 2): any project path, git
// work tree or not — only the ignored marks need git.
const treeQuery = z.object({
  root: z.string().min(1),
  dir: z.string().default(''),
  ignored: z.enum(['0', '1']).default('0'),
});

repoRouter.get('/:id/repo/tree', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, treeQuery, req.query);
  if (!parsed) return;
  const query = parsed;
  try {
    const { rootReal } = await resolveProjectRoot(req.params.id as string, query.root);
    const isRepo = (await repoInfo(rootReal)) !== null;
    res.json(await listRepoDirectory(rootReal, query.root, isRepo, query.dir, query.ignored === '1'));
  } catch (error) {
    sendRepoError(res, error);
  }
});

const fileQuery = z.object({
  root: z.string().min(1),
  path: z.string().min(1),
  // Read from a commit instead of the work tree (a deleted file's last
  // version): HEAD, or a sha as the other endpoints take one.
  rev: z.union([z.literal('HEAD'), SHA]).optional(),
});

repoRouter.get('/:id/repo/file', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, fileQuery, req.query);
  if (!parsed) return;
  const query = parsed;
  try {
    if (query.rev === undefined) {
      const { rootReal } = await resolveProjectRoot(req.params.id as string, query.root);
      res.json(await readWorkingFile(rootReal, query.path));
      return;
    }
    const { rootReal, info } = await openRepo(req.params.id as string, query.root);
    res.json(await readCommittedFile(rootReal, info, query.rev, await resolveInsideRoot(rootReal, query.path)));
  } catch (error) {
    sendRepoError(res, error);
  }
});

// The history (phase 3): the local branches' commits a page at a time,
// with the branches themselves on the first page.
const logQuery = z.object({
  root: z.string().min(1),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,512}$/).optional(),
  limit: z.coerce.number().int().min(1).max(LOG_PAGE_MAX).default(LOG_PAGE_DEFAULT),
  // Only these local branches, comma-separated; matched against the repo's
  // own list before git sees any of them.
  branches: z.string().max(4096).optional(),
});

repoRouter.get('/:id/repo/log', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, logQuery, req.query);
  if (!parsed) return;
  try {
    const { rootReal } = await openRepo(req.params.id as string, parsed.root);
    const asked = parsed.branches;
    const branches = asked === undefined ? null : await localBranches(rootReal, asked.split(',').filter(Boolean));
    res.json(await readLogPage(rootReal, parsed.cursor ?? null, parsed.limit, branches));
  } catch (error) {
    sendRepoError(res, error);
  }
});

// One file's history (the file card's 歷史): its commits from HEAD,
// across renames, a page at a time.
const fileHistoryQuery = z.object({
  root: z.string().min(1),
  path: z.string().min(1).max(4096),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,512}$/).optional(),
  limit: z.coerce.number().int().min(1).max(FILE_HISTORY_PAGE_MAX).default(FILE_HISTORY_PAGE_DEFAULT),
});

repoRouter.get('/:id/repo/file-history', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, fileHistoryQuery, req.query);
  if (!parsed) return;
  try {
    const { rootReal, info } = await openRepo(req.params.id as string, parsed.root);
    const file = await resolveInsideRoot(rootReal, parsed.path);
    res.json(await readFileHistory(rootReal, info, file.relative, parsed.cursor ?? null, parsed.limit));
  } catch (error) {
    sendRepoError(res, error);
  }
});

// Finding a file by name (quick open): the root's files, from git.
repoRouter.get('/:id/repo/files', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, rootQuery, req.query);
  if (!parsed) return;
  try {
    const { rootReal } = await resolveProjectRoot(req.params.id as string, parsed.root);
    // Never offered: the backend's own state or the user's keys under the root.
    res.json(await readFileList(rootReal, (absolute) => !isDeniedPath(absolute)));
  } catch (error) {
    sendRepoError(res, error);
  }
});

const touchedQuery = z.object({ session: z.string().min(1).max(SESSION_ID_MAX_CHARS) });

// The files a conversation of the project changed (contract/repo.ts
// RepoTouchedFiles, process/session-touched.ts).
repoRouter.get('/:id/repo/touched', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, touchedQuery, req.query);
  if (!parsed) return;
  const projectId = req.params.id as string;
  try {
    const project = await projectStore.getProject(projectId);
    const session = await registry.getSessionRecord(parsed.session);
    if (!project || project.deletedAt) {
      sendError(res, 404, 'project_not_found', 'project not found');
      return;
    }
    if (!session || session.projectId !== projectId) {
      sendError(res, 404, 'not_found', 'session not found');
      return;
    }
    res.json(await sessionTouchedFiles(projectId, session));
  } catch (error) {
    sendRepoError(res, error);
  }
});

const changeScopesQuery = z.object({ root: z.string().min(1), session: z.string().min(1).max(SESSION_ID_MAX_CHARS), conversation: z.string().min(1).max(200).optional() });

// One conversation's changes in a root by scope (contract/repo.ts
// RepoChangeScopes, turn-changes/): each turn, the whole conversation, the
// branch against the default one. The files and diffs of a scope are read
// with /repo/compare and /repo/diff (range=direct).
repoRouter.get('/:id/repo/change-scopes', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, changeScopesQuery, req.query);
  if (!parsed) return;
  const projectId = req.params.id as string;
  try {
    const session = await registry.getSessionRecord(parsed.session);
    if (!session || session.projectId !== projectId) {
      sendError(res, 404, 'not_found', 'session not found');
      return;
    }
    const conversationId = parsed.conversation ?? session.activeConversationId;
    if (!conversationId || !session.conversations?.some((conversation) => conversation.id === conversationId)) {
      sendError(res, 404, 'not_found', 'conversation not found');
      return;
    }
    const { rootReal, info } = await openRepo(projectId, parsed.root);
    res.json(await readChangeScopes(rootReal, info, parsed.root, conversationId));
  } catch (error) {
    sendRepoError(res, error);
  }
});
