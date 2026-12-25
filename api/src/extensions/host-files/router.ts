import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { HOST_FILES_ARCHIVE_HEADERS, hostFolderNameProblem, type HostFileListing, type HostFilePlaces, type HostFilesSettings } from '../../contract/hostFiles.js';
import { t } from '../../i18n/index.js';
import type { ModuleHost } from '../../module-host/types.js';
import { tokenHash, type HostFilesEndpoint, type HostFilesLog } from './log.js';
import { writeZip, type ZipEntry } from './zip.js';
import { createConcurrencyGate, createRateLimiter, type RateBucket } from './limits.js';
import { requestedPath } from './paths.js';
import type { PlaceStep } from './places.js';
import { HostFileError, HostFileFailure, type ArchivePlan, type HostFilesLimits, type HostFilesReader, type RawFile } from './reader.js';
import type { HostFilesSettingsStore } from './settings.js';

// /api/host-files (§2): the user's own
// login only, never the local tool token a CLI in a tmux holds (it has
// its own shell; reading through Hestia would get around the CLI's own
// rules) — a server-side check; the app's locks are only its look. Every
// answer `Cache-Control: private, no-store`. A refusal is answered with
// its code (contract errors.ts) and counted; a Node error carrying a path
// never reaches the backend's last error handler, which would log it whole.

export type HostFilesRouterDeps = {
  reader: HostFilesReader;
  settings: HostFilesSettingsStore;
  log: HostFilesLog;
  limits: HostFilesLimits;
  now: () => number;
  /** The starting places (places.ts), each look run by `step`. */
  places: (step: PlaceStep) => Promise<HostFilePlaces>;
  /** /unlock, behind the same login check; none without it. */
  unlock?: Router;
  /** The login check, errors, the bearer token and the guarded folders' pending error (the module host). */
  host: { auth: Pick<ModuleHost['auth'], 'requireLogin' | 'bearerToken' | 'granter'>; http: ModuleHost['http']; files: Pick<ModuleHost['files'], 'pendingFolder' | 'folderMarks'> };
};

const settingsBody = z.object({ outsideProjects: z.boolean() });
const folderBody = z.object({ parent: z.string(), name: z.string() });

function timeout<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout;
  return Promise.race([work, new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms); })]).finally(() => clearTimeout(timer));
}
const TIMED_OUT = Symbol('timed out');

export function createHostFilesRouter(deps: HostFilesRouterDeps): Router {
  const { reader, settings, log, limits } = deps;
  const rates = createRateLimiter({ list: limits.listPerMinute, read: limits.readsPerMinute, folders: limits.foldersPerMinute }, deps.now);
  const gate = createConcurrencyGate({ perLogin: limits.concurrentPerLogin, total: limits.concurrentTotal, waitMs: limits.concurrencyWaitMs });
  const { sendError } = deps.host.http;
  // The login whose unlock grants count.
  const loginOf = (req: Request) => deps.host.auth.granter(req)?.session ?? null;
  const router = Router();
  router.use(deps.host.auth.requireLogin);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  if (deps.unlock) router.use('/unlock', deps.unlock);

  function refuse(res: Response, endpoint: HostFilesEndpoint, error: unknown, target: string | null, token: string | null): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (error instanceof HostFileError) {
      if (error.block) log.blocked(endpoint, error.block, target, token);
      sendError(res, error.status, error.code, error.message, error.params);
      return;
    }
    const pending = deps.host.files.pendingFolder(error);
    if (pending !== null) {
      sendError(res, 503, 'path_permission_pending', (error as Error).message, { folder: pending });
      return;
    }
    log.failed(endpoint, error instanceof HostFileFailure ? error.code : (error as NodeJS.ErrnoException)?.code ?? 'unknown', target);
    sendError(res, 500, 'internal_error', 'internal server error');
  }

  /** The path (the query's, or `asked`), the rate and a slot; null once it has answered. */
  async function admit(req: Request, res: Response, endpoint: HostFilesEndpoint, bucket: RateBucket, asked: unknown = req.query.path): Promise<{ target: string; token: string | null; release: () => void } | null> {
    const token = deps.host.auth.bearerToken(req);
    const target = requestedPath(asked);
    if (!target) {
      sendError(res, 400, 'invalid_request', t('hostFiles.error.invalidPath'));
      return null;
    }
    const login = tokenHash(token);
    const wait = rates.take(login, bucket);
    if (wait !== null) {
      log.blocked(endpoint, 'rate_limited', target, token);
      res.setHeader('Retry-After', String(wait));
      sendError(res, 429, 'rate_limited', t('hostFiles.error.rateLimited'), { retryAfter: String(wait) });
      return null;
    }
    const release = await gate.acquire(login);
    if (!release) {
      log.blocked(endpoint, 'rate_limited', target, token);
      const retry = Math.max(1, Math.ceil(limits.concurrencyWaitMs / 1000));
      res.setHeader('Retry-After', String(retry));
      sendError(res, 429, 'rate_limited', t('hostFiles.error.rateLimited'), { retryAfter: String(retry) });
      return null;
    }
    return { target, token, release };
  }

  // The folders' marks (filesystem_marks, the module host's files.folderMarks):
  // a folder or a symlink to one, never a blocked or locked entry. Without
  // the port, or when they can't be told, the listing as it is.
  async function withMarks(listing: HostFileListing): Promise<HostFileListing> {
    const folders = listing.entries.filter((entry) => (entry.type === 'dir' || (entry.type === 'symlink' && entry.target === 'dir')) && !entry.blocked && !entry.sensitive && !entry.lockable);
    if (!deps.host.files.folderMarks || !folders.length) return listing;
    try {
      const marks = await deps.host.files.folderMarks(listing.path, folders.map((entry) => entry.path));
      if (!marks.size) return listing;
      return { ...listing, entries: listing.entries.map((entry) => { const found = marks.get(entry.path); return found ? { ...entry, marks: found } : entry; }) };
    } catch {
      return listing;
    }
  }

  router.get('/list', async (req, res) => {
    const admitted = await admit(req, res, 'list', 'list');
    if (!admitted) return;
    const { target, token, release } = admitted;
    const work = reader.list(target, loginOf(req));
    void work.finally(release).catch(() => {});
    try {
      // The listing has its own deadline (truncated: 'timeout'); this one is for a step stuck before it.
      const listing = await timeout(work, limits.listTimeoutMs + 1000);
      if (listing === TIMED_OUT) {
        log.blocked('list', 'timeout', target, token);
        sendError(res, 504, 'path_read_timeout', t('hostFiles.error.timeout'));
        return;
      }
      if (listing.truncated === 'timeout') log.blocked('list', 'timeout', target, token);
      log.read('list');
      res.json(await withMarks(listing));
    } catch (error) {
      refuse(res, 'list', error, target, token);
    }
  });

  router.get('/content', async (req, res) => {
    const admitted = await admit(req, res, 'content', 'read');
    if (!admitted) return;
    const { target, token, release } = admitted;
    const work = reader.content(target, loginOf(req));
    void work.finally(release).catch(() => {});
    try {
      const content = await timeout(work, limits.contentTimeoutMs);
      if (content === TIMED_OUT) {
        log.blocked('content', 'timeout', target, token);
        sendError(res, 504, 'path_read_timeout', t('hostFiles.error.timeout'));
        return;
      }
      log.read('content');
      res.json(content);
    } catch (error) {
      refuse(res, 'content', error, target, token);
    }
  });

  // A file open and checked, sent as an attachment: only the size fstat
  // gave (a file growing while it is sent sends no more; one shrinking
  // ends the connection short), within `ms` of `started`.
  function sendFile(res: Response, file: RawFile, endpoint: HostFilesEndpoint, ms: number, started: number, release: () => void, target: string, token: string | null): void {
    const { handle, size, type, name } = file;
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', String(size));
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    const stream = handle.createReadStream({ start: 0, end: Math.max(0, size - 1), autoClose: true });
    let sent = 0;
    const left = Math.max(0, ms - (deps.now() - started));
    const timer = setTimeout(() => {
      log.blocked(endpoint, 'timeout', target, token);
      stream.destroy();
      res.destroy();
    }, left);
    const done = () => {
      clearTimeout(timer);
      release();
    };
    stream.on('data', (chunk: Buffer | string) => { sent += chunk.length; });
    stream.on('error', (error) => {
      done();
      log.failed(endpoint, (error as NodeJS.ErrnoException).code ?? 'unknown', target);
      res.destroy();
    });
    stream.on('end', () => {
      if (sent < size) res.destroy();
    });
    stream.on('close', done);
    res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
    log.read(endpoint);
    if (size === 0) {
      stream.destroy();
      res.end();
      return;
    }
    stream.pipe(res);
  }

  // Opens the file `open` names in its time, or answers the refusal; the slot goes back when it isn't sent.
  async function opened(res: Response, endpoint: HostFilesEndpoint, open: (target: string) => Promise<RawFile>, ms: number, admitted: { target: string; token: string | null; release: () => void }): Promise<RawFile | null> {
    const { target, token, release } = admitted;
    const work = open(target);
    let file;
    try {
      file = await timeout(work, ms);
    } catch (error) {
      release();
      refuse(res, endpoint, error, target, token);
      return null;
    }
    if (file === TIMED_OUT) {
      // Closed when (if) the open finishes.
      void work.then((late) => late.handle.close(), () => {}).finally(release);
      log.blocked(endpoint, 'timeout', target, token);
      sendError(res, 504, 'path_read_timeout', t('hostFiles.error.timeout'));
      return null;
    }
    return file;
  }

  router.get('/raw', async (req, res) => {
    const admitted = await admit(req, res, 'raw', 'read');
    if (!admitted) return;
    const started = deps.now();
    const file = await opened(res, 'raw', (target) => reader.raw(target, loginOf(req)), limits.rawTimeoutMs, admitted);
    if (file) sendFile(res, file, 'raw', limits.rawTimeoutMs, started, admitted.release, admitted.target, admitted.token);
  });

  // Any file, to save (下載).
  router.get('/download', async (req, res) => {
    const admitted = await admit(req, res, 'download', 'read');
    if (!admitted) return;
    const started = deps.now();
    const file = await opened(res, 'download', (target) => reader.download(target, loginOf(req)), limits.contentTimeoutMs, admitted);
    if (file) sendFile(res, file, 'download', limits.downloadTimeoutMs, started, admitted.release, admitted.target, admitted.token);
  });

  // A folder as a .zip (contract HOST_FILES_ARCHIVE_HEADERS): what goes in
  // is found and checked first, so a refusal (too large, too slow) comes
  // before any byte; each file is opened and checked again as it is written.
  router.get('/archive', async (req, res) => {
    const admitted = await admit(req, res, 'download', 'read');
    if (!admitted) return;
    const { target, token, release } = admitted;
    let plan: ArchivePlan;
    try {
      plan = await reader.archive(target);
    } catch (error) {
      release();
      refuse(res, 'download', error, target, token);
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${plan.name}.zip`)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader(HOST_FILES_ARCHIVE_HEADERS.files, String(plan.files.length));
    res.setHeader(HOST_FILES_ARCHIVE_HEADERS.skipped, String(plan.skipped));
    const timer = setTimeout(() => {
      log.blocked('download', 'timeout', target, token);
      res.destroy();
    }, limits.archiveTimeoutMs);
    async function* entries(): AsyncGenerator<ZipEntry> {
      for (const folder of plan.folders) yield { name: folder.name, modified: folder.modified };
      for (const file of plan.files) {
        const handle = await reader.openArchived(file);
        if (!handle) continue;
        yield { name: file.name, modified: file.modified, open: async () => handle.createReadStream({ start: 0, end: Math.max(0, file.size - 1), autoClose: true }) };
      }
    }
    try {
      await writeZip(res, entries());
      log.read('download');
      res.end();
    } catch (error) {
      if (!res.destroyed) log.failed('download', (error as NodeJS.ErrnoException)?.code ?? 'unknown', target);
      res.destroy();
    } finally {
      clearTimeout(timer);
      release();
    }
  });

  // Names and paths only (places.ts), counted with the listings. Each
  // place's look takes a slot of the gate, keyed by the place rather than
  // the login (so a stuck mount root holds one thread, however often it is
  // asked for), and has its own time; one without a slot in time, or past
  // its time, is left out. Its slot comes back when the look really ends.
  router.get('/places', async (req, res) => {
    const token = deps.host.auth.bearerToken(req);
    const wait = rates.take(tokenHash(token), 'list');
    if (wait !== null) {
      res.setHeader('Retry-After', String(wait));
      sendError(res, 429, 'rate_limited', t('hostFiles.error.rateLimited'), { retryAfter: String(wait) });
      return;
    }
    const step: PlaceStep = async (place, look) => {
      const release = await gate.acquire(`place:${place}`);
      if (!release) return null;
      const work = look();
      void work.finally(release).catch(() => {});
      const result = await timeout(work, limits.placesTimeoutMs).catch(() => null);
      if (result !== TIMED_OUT) return result;
      log.blocked('list', 'timeout', place, token);
      return null;
    };
    try {
      res.json((await deps.places(step)) satisfies HostFilePlaces);
    } catch (error) {
      log.failed('list', (error as NodeJS.ErrnoException)?.code ?? 'unknown', null);
      sendError(res, 500, 'internal_error', 'internal server error');
    }
  });

  // A new, empty folder (the module's one write; reader.createFolder):
  // counted apart from the reads, through the same gate.
  router.post('/folders', async (req, res) => {
    const body = folderBody.safeParse(req.body);
    if (!body.success) {
      sendError(res, 400, 'invalid_request', 'parent and name are required');
      return;
    }
    if (hostFolderNameProblem(body.data.name)) {
      sendError(res, 400, 'invalid_request', t('hostFiles.error.invalidFolderName'));
      return;
    }
    const admitted = await admit(req, res, 'folders', 'folders', body.data.parent);
    if (!admitted) return;
    const { target, token, release } = admitted;
    try {
      const made = await reader.createFolder(target, body.data.name);
      log.read('folders');
      res.status(201).json(made);
    } catch (error) {
      refuse(res, 'folders', error, target, token);
    } finally {
      release();
    }
  });

  router.get('/settings', async (_req, res) => {
    res.json((await settings.get()) satisfies HostFilesSettings);
  });
  router.put('/settings', async (req, res) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'invalid_request', 'outsideProjects is required');
      return;
    }
    res.json(await settings.save(parsed.data));
  });

  router.get('/stats', (_req, res) => {
    res.json(log.stats());
  });

  return router;
}
