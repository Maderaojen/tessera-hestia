import { Router, type Request, type Response } from 'express';
import { FileGuardError } from '@maderaojen/fs-guard';
import { z } from 'zod';
import { FILE_REF_MAX_LENGTH, FILE_REFS_MAX_PATHS, type FileRefsResponse } from '../contract/session-files.js';
import { allowedRoots, readSessionFile, readSessionImage, resolveFileRef, SessionFileError, type AllowedRoot } from '../files/session-files.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { requireSession } from './session-request.js';
import { requireLogin } from './login-guard.js';

// The chat's file links (docs/specs/chat-file-links.md; contract
// session-files.ts): which paths a reply mentions are files this session
// may show, and showing one. They read files from disk, so only the user's
// own login may call them, never the local tool token a CLI holds.
export const sessionFilesRouter = Router();

async function rootsFor(req: Request, res: Response): Promise<AllowedRoot[] | null> {
  const session = await requireSession(res, req.params.id);
  if (!session) return null;
  return allowedRoots(session);
}

function sendFileError(res: Response, error: unknown): void {
  if (error instanceof SessionFileError) {
    if (error.code === 'outside') sendError(res, 403, 'path_outside_project', error.message);
    else if (error.code === 'blocked') sendError(res, 403, 'path_sensitive', error.message);
    else if (error.code === 'missing' || error.code === 'not_file') sendError(res, 404, 'path_not_found', error.message);
    else if (error.code === 'too_large') sendError(res, 413, 'unsupported_media', error.message);
    else sendError(res, 415, 'unsupported_media', error.message);
    return;
  }
  // The guard's own reasons are not told apart here (routes/repo.ts does):
  // SessionFileError has said them already, so what is left is a file that
  // went away in between.
  if (error instanceof FileGuardError) {
    sendError(res, 404, 'path_not_found', error.message);
    return;
  }
  throw error;
}

const refsBody = z.object({ paths: z.array(z.string().min(1).max(FILE_REF_MAX_LENGTH)).max(FILE_REFS_MAX_PATHS) });

sessionFilesRouter.post('/:id/file-refs', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, refsBody, req.body);
  if (!parsed) return;
  const roots = await rootsFor(req, res);
  if (!roots) return;
  const inputs = [...new Set(parsed.paths)];
  const body: FileRefsResponse = { refs: await Promise.all(inputs.map((input) => resolveFileRef(input, roots))) };
  res.json(body);
});

const fileQuery = z.object({ path: z.string().min(1).max(FILE_REF_MAX_LENGTH) });

sessionFilesRouter.get('/:id/files', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, fileQuery, req.query);
  if (!parsed) return;
  const roots = await rootsFor(req, res);
  if (!roots) return;
  try {
    res.json(await readSessionFile(parsed.path, roots));
  } catch (error) {
    sendFileError(res, error);
  }
});

// Images only, as bytes the app shows from a blob URL: never SVG, HTML or
// text, nothing a browser could run, and headers that keep it so if this
// URL were opened directly.
sessionFilesRouter.get('/:id/files/raw', requireLogin, async (req, res) => {
  const parsed = parseRequest(res, fileQuery, req.query);
  if (!parsed) return;
  const roots = await rootsFor(req, res);
  if (!roots) return;
  try {
    const { type, bytes } = await readSessionImage(parsed.path, roots);
    res.setHeader('Content-Type', type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(bytes);
  } catch (error) {
    sendFileError(res, error);
  }
});
