import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer, { MulterError } from 'multer';
import {
  attachmentById, extensionFor, KEPT_UPLOAD_FOLDER, mimeFor, NOTES_UPLOAD_FOLDER, safeUploadName, withPromptText,
} from '../uploads/attachments.js';
import { UPLOADS_DIR } from '../config.js';
import { UPLOAD_MAX_BYTES, type UploadResponse } from '../contract/attachments.js';
import * as registry from '../registry/index.js';
import { sendError } from '../http/errors.js';
import { requireSession } from './session-request.js';
import { acquireUpload, discardUpload, uploadStorage, UploadResourceError, commitUpload, cancelUpload, UPLOAD_TIMEOUT_MS } from '../uploads/storage.js';


export const uploadsRouter = Router();

// Stream files into private staging; admission is shared by both upload routes.
const multipartLimits = { files: 1, fields: 0, parts: 1, fieldNameSize: 100, fieldSize: 1024, headerPairs: 20 };
function boundedUpload(parser: ReturnType<typeof multer>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let release: (() => void) | undefined;
    try {
      release = await acquireUpload();
      const done = release;
      if (req.aborted || res.destroyed) { done(); return; }
      let stopped = false;
      const timer = setTimeout(() => { req.destroy(new Error('upload timeout')); }, UPLOAD_TIMEOUT_MS);
      timer.unref();
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        // Do not release an admission slot until an active disk write stops.
        void cancelUpload(req).catch(() => {}).finally(done);
      };
      req.once('aborted', stop);
      res.once('close', () => { if (!res.writableFinished) stop(); });
      res.once('finish', () => { clearTimeout(timer); done(); });
      parser.single('file')(req, res, (error: unknown) => {
        if (stopped || req.aborted || res.destroyed) { stop(); return; }
        if (error) { clearTimeout(timer); done(); next(error); return; }
        next();
      });
    } catch (error) { release?.(); next(error); }
  };
}
const sessionUpload = multer({
  storage: uploadStorage,
  // Browsers send a file's name as UTF-8; multer reads latin1 by default.
  defParamCharset: 'utf8',
  limits: { ...multipartLimits, fileSize: UPLOAD_MAX_BYTES },
});

// Saves an uploaded file under <UPLOADS_DIR>/<sessionId>/ on this host —
// the same machine running tmux/the provider CLI — and answers with it as
// an attachment (uploads/attachments.ts), including the text a message puts in to
// make the CLI read it. See config.ts's own comment on why a file path is
// the only viable way to get real bytes to the model through a
// keystroke-simulation pipeline.
uploadsRouter.post('/:id/uploads', async (req, res, next) => {
  const sessionId = req.params.id as string;
  const session = await requireSession(res, sessionId);
  if (!session) return;
  res.locals.uploadSessionId = session.id;
  next();
}, boundedUpload(sessionUpload), async (req, res) => {
  await saveUpload(req, res, res.locals.uploadSessionId as string);
});

// Saves the request's file under <UPLOADS_DIR>/<dirName>/ and answers with
// it as an attachment — plus, for PWAs cached before attachments, its path.
// An image is `<uuid><ext>`; any other file keeps its own name
// in a folder of its own, `<uuid>/<name>`.
async function saveUpload(req: Request, res: Response, dirName: string): Promise<void> {
  if (!req.file) {
    sendError(res, 400, 'upload_rejected', 'no file');
    return;
  }
  const ext = extensionFor(req.file.mimetype);
  const id = ext ? `${dirName}/${randomUUID()}${ext}` : `${dirName}/${randomUUID()}/${safeUploadName(req.file.originalname)}`;
  const attachment = attachmentById(id);
  if (!attachment) { await discardUpload(req.file); throw new Error(`uploads can't be kept under ${dirName}`); }
  const filePath = path.join(UPLOADS_DIR, attachment.id);
  await commitUpload(req, req.file, filePath);
  res.status(201).json({ attachment: withPromptText(attachment), path: filePath } satisfies UploadResponse);
}

// Serves an uploaded image back to the browser for thumbnail rendering —
// the CLI's reference is a path on this machine, which a browser can't
// load directly. path.basename() on the param strips any directory
// components a request could smuggle in (e.g. `../../etc/passwd`), so the
// lookup can only ever resolve to a file directly inside this session's
// own upload directory, never outside it — req.params.id is itself
// unconstrained user input, but scoping the read to
// `<UPLOADS_DIR>/<id>/<basename>` means the worst a wrong/foreign id can
// do is a 404, not a path traversal.
uploadsRouter.get('/:id/uploads/:filename', async (req, res) => {
  const sessionId = req.params.id as string;
  const session = await requireSession(res, sessionId);
  if (!session) return;
  sendUpload(res, sessionId, req.params.filename as string);
});

// Any other file a session's composer attached, as a download: never shown
// inline, whatever it holds. Only an id uploads/attachments.ts accepts is read.
uploadsRouter.get('/:id/uploads/:dir/:name', async (req, res) => {
  const session = await registry.getSession(req.params.id as string);
  sendFileUpload(res, session ? attachmentById(`${session.id}/${req.params.dir as string}/${req.params.name as string}`) : null);
});

// A file (not an image) as a download, if `attachment` names one.
function sendFileUpload(res: Response, attachment: ReturnType<typeof attachmentById>): void {
  if (!attachment || attachment.kind !== 'file' || !attachment.name) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
    'X-Content-Type-Options': 'nosniff',
  };
  res.sendFile(attachment.id, { root: UPLOADS_DIR, headers }, (err) => {
    if (err && !res.headersSent) sendError(res, 404, 'not_found', 'not found');
  });
}

// Sends <UPLOADS_DIR>/<dirName>/<basename of filename>, if it's one of the
// image types uploads accept.
function sendUpload(res: Response, dirName: string, requested: string): void {
  const filename = path.basename(requested);
  const mime = mimeFor(filename);
  if (!mime) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  // `root` (rather than handing sendFile an absolute path directly) does
  // double duty: it's what actually enforces the traversal boundary this
  // route promises (basename() above already guarantees `filename` has no
  // path separators, but this is belt-and-suspenders), and it's *required*
  // here for a real reason — 'send' (which sendFile delegates to) applies
  // its default dotfiles:'ignore' policy to every segment of an absolute
  // path with no root, and this host's real upload path runs through
  // `~/.config/...`; without root, that dotfile segment alone was causing
  // every request to 404 regardless of whether the file existed.
  // nosniff: the type was the uploader's claim, never checked against the
  // bytes, so a browser must not guess another one (HTML, say) from them.
  const headers = { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff' };
  res.sendFile(path.join(dirName, filename), { root: UPLOADS_DIR, headers }, (err) => {
    if (err && !res.headersSent) sendError(res, 404, 'not_found', 'not found');
  });
}

// Images attached to notes while there was 便箋 (gone, ADR 0129): messages a
// note was put into still show theirs. Read only. Mounted at /api/notes.
export const noteUploadsRouter = Router();

noteUploadsRouter.get('/uploads/:filename', (req, res) => {
  sendUpload(res, NOTES_UPLOAD_FOLDER, req.params.filename as string);
});

// Uploads tied to no session (capability kept_uploads): what a ticket's
// 退回 shows with its reason (docs/specs/work-ledger.md §7 「退回附的東西」)
// stays as long as the ticket, while a session's uploads go a day after the
// session is purged (extensions/upkeep). Any file, as a session's
// composer takes; kept under <UPLOADS_DIR>/kept/, which the upkeep never
// sweeps. Mounted at /api/uploads.
export const keptUploadsRouter = Router();

keptUploadsRouter.post('/', boundedUpload(sessionUpload), async (req, res) => {
  await saveUpload(req, res, KEPT_UPLOAD_FOLDER);
});

keptUploadsRouter.get(`/${KEPT_UPLOAD_FOLDER}/:filename`, (req, res) => {
  sendUpload(res, KEPT_UPLOAD_FOLDER, req.params.filename as string);
});

keptUploadsRouter.get(`/${KEPT_UPLOAD_FOLDER}/:dir/:name`, (req, res) => {
  sendFileUpload(res, attachmentById(`${KEPT_UPLOAD_FOLDER}/${req.params.dir as string}/${req.params.name as string}`));
});

// A too-large file (or too many files) throws a MulterError that would
// otherwise fall through to server.ts's generic 500 handler — a clear 400
// is much more useful here than "internal server error" for something
// that's entirely the request's own fault. Recognized as error-handling
// middleware by Express purely from having 4 params, same as server.ts's
// own top-level one.
function multerErrorAsBadRequest(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (err instanceof UploadResourceError) { sendError(res, err.status, err.code, err.message); return; }
  if (err instanceof MulterError) {
    sendError(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'upload_too_large' : 'invalid_request', err.message);
    return;
  }
  next(err);
}

uploadsRouter.use(multerErrorAsBadRequest);
keptUploadsRouter.use(multerErrorAsBadRequest);
