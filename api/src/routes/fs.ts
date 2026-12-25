import { Router, type Response } from 'express';
import { FsBrowserError, listDirectory, searchDirectories } from '../files/fs-browser.js';
import { sendError } from '../http/errors.js';
import { requireLogin } from './login-guard.js';
import { folderMarker } from '../files/folder-marks.js';
import { repoInfo } from '../git/repo-reader.js';
import { changedCount, currentBranch, listWorktrees } from '../git/worktree.js';
import { PermissionPending, protectedFolders } from '../host-platform/protected-folders.js';
import { FOLDER_PINS_MAX, type DirListing } from '../contract/fs.js';
import { NotAFolder, PinsFull, folderShortcuts, pinPathOf } from '../files/folder-shortcuts.js';

// The folder picker's directory listing and search, and one folder's info
// (filesystem_marks: the listing's folders carry their marks,
// files/folder-marks.ts). Only the user's login, never the local tool token
// (an LLM in a tmux has its own shell).
export const fsRouter = Router();
fsRouter.use(requireLogin);

function sendBrowserError(res: Response, err: FsBrowserError): void {
  if (err.code === 'PERMISSION_PENDING') { sendError(res, 503, 'path_permission_pending', err.message, { folder: err.folder ?? '' }); return; }
  const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'FORBIDDEN' ? 403 : 400;
  const code = err.code === 'NOT_FOUND' ? 'path_not_found' : err.code === 'FORBIDDEN' ? 'path_forbidden' : 'path_not_a_directory';
  sendError(res, status, code, err.message);
}

fsRouter.get('/', async (req, res) => {
  const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
  try {
    const listing = await (typeof req.query.base === 'string' ? listDirectory(requestedPath, req.query.base) : listDirectory(requestedPath));
    res.json(await withMarks(listing));
  } catch (err) {
    if (err instanceof FsBrowserError) {
      sendBrowserError(res, err);
      return;
    }
    throw err;
  }
});

/** The listing with its folders' marks; without them when they can't be told (never a failed listing). */
async function withMarks(listing: DirListing): Promise<DirListing> {
  if (!listing.entries.length) return listing;
  try {
    const marks = await folderMarker().marks(listing.path, listing.entries.map((entry) => entry.path));
    if (!marks.size) return listing;
    return { ...listing, entries: listing.entries.map((entry) => { const found = marks.get(entry.path); return found ? { ...entry, marks: found } : entry; }) };
  } catch {
    return listing;
  }
}

// One folder's branch, changes, worktrees, project and latest session: for
// the one folder marked in the picker, asked when it is (git runs here).
fsRouter.get('/info', async (req, res) => {
  const requestedPath = req.query.path;
  if (typeof requestedPath !== 'string' || !requestedPath.startsWith('/') || requestedPath.length > 4096 || requestedPath.includes('\0')) {
    sendError(res, 400, 'invalid_request', 'Expected an absolute path'); return;
  }
  try {
    const info = await protectedFolders().read(requestedPath, () => folderMarker().info(requestedPath, { repoInfo, currentBranch, changedCount, listWorktrees }));
    res.json(info);
  } catch (err) {
    if (err instanceof PermissionPending) { sendError(res, 503, 'path_permission_pending', err.message, { folder: err.folder }); return; }
    throw err;
  }
});

// The places to get to in one step (folder_shortcuts, files/folder-shortcuts.ts):
// the pins kept on this host and the folders sessions ran in most.
fsRouter.get('/shortcuts', async (_req, res) => {
  res.json(await folderShortcuts().shortcuts());
});

// A folder pinned, or a pin moved: before `before` (one of the pins), else last.
fsRouter.post('/pins', async (req, res) => {
  const body = (req.body ?? {}) as { path?: unknown; before?: unknown };
  const target = pinPathOf(body.path);
  const before = body.before === undefined || body.before === null ? null : pinPathOf(body.before);
  if (!target || (body.before !== undefined && body.before !== null && !before)) { sendError(res, 400, 'invalid_request', 'Expected an absolute path'); return; }
  try {
    res.json(await folderShortcuts().pin(target, before));
  } catch (err) {
    if (err instanceof PinsFull) { sendError(res, 409, 'folder_pins_full', err.message, { limit: String(FOLDER_PINS_MAX) }); return; }
    if (err instanceof NotAFolder) { sendError(res, 404, 'path_not_found', err.message); return; }
    throw err;
  }
});

fsRouter.delete('/pins', async (req, res) => {
  const target = pinPathOf(req.query.path);
  if (!target) { sendError(res, 400, 'invalid_request', 'Expected an absolute path'); return; }
  res.json(await folderShortcuts().unpin(target));
});

fsRouter.get('/search', async (req, res) => {
  const query = req.query.query;
  const requestedPath = req.query.path;
  if (typeof query !== 'string' || query.length === 0 || query.length > 1024 || typeof requestedPath !== 'string' || requestedPath.length > 4096 || query.includes('\0') || requestedPath.includes('\0')) {
    sendError(res, 400, 'invalid_request', 'Expected a path and a non-empty query'); return;
  }
  const controller = new AbortController();
  const cancel = () => { if (!res.writableEnded) controller.abort(); };
  res.on('close', cancel);
  try { res.json(await searchDirectories(requestedPath, query, { signal: controller.signal })); }
  catch (err) {
    if (controller.signal.aborted) return;
    if (err instanceof FsBrowserError) { sendBrowserError(res, err); return; }
    throw err;
  } finally { res.off('close', cancel); }
});
