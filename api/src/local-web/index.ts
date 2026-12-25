// 本機模式 (docs/plans/local-mode.md; ADR 0078 §2): this backend serves the
// built web frontend itself, on its own port beside /api, so the browser on
// the same machine opens http://127.0.0.1:<port>/ with no Tailscale and no
// Cloudflare. The pages give nothing by themselves: signing in is the
// pairing code `hestia web` gets with the local tool token (cli/main.ts).
//
// Who gets the pages is the host's 遠端控制 (remote-control/): this
// computer always, the tailnet only while it is on. Its gate turns
// the rest away before they get here (server.ts); checked here again, so
// the pages never go out on their own to a way it doesn't let in (they
// fall through to Express's 404, as before there were pages). Behind the
// DNS rebinding check like every route (server.ts).
//
// Wired in by one line in main.ts through createApp's `pages` (not a
// HestiaModule: a module's routes all live under /api). To take it out,
// delete this folder and that line; `/` answers 404 again.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express, { Router, type RequestHandler, type Response } from 'express';
import { PREVIEW_FRAME_PATH, PREVIEW_FRAME_POLICY } from '../contract/webServing.js';
import { reachedBy, wayAllowed, type RemoteControl } from '../remote-control/index.js';
import { parseHeadersFile } from './headers.js';

export { findWebDir } from './webDir.js';

// Vite names every file under /assets/ by its content.
const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

function readHeaders(dir: string): [string, string][] {
  try {
    return parseHeadersFile(readFileSync(path.join(dir, '_headers'), 'utf8'));
  } catch {
    return [];
  }
}

/** The pages in `dir` (a web build with index.html), for whoever `control` (the setting now) lets in. */
export function createLocalWeb({ dir, control }: { dir: string; control: () => RemoteControl }): RequestHandler {
  const headers = readHeaders(dir);
  const router = Router();
  const page = (res: Response) => {
    for (const [name, value] of headers) res.setHeader(name, value);
  };

  router.use((req, res, next) => {
    const isApi = req.path === '/api' || req.path.startsWith('/api/');
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isApi || req.path === '/_headers' || !wayAllowed(control(), reachedBy(req))) {
      next('router');
      return;
    }
    page(res);
    next();
  });

  router.get(PREVIEW_FRAME_PATH, (_req, res, next) => {
    res.setHeader('Content-Security-Policy', PREVIEW_FRAME_POLICY);
    res.removeHeader('X-Frame-Options');
    res.sendFile(PREVIEW_FRAME_PATH.slice(1), { root: dir, headers: { 'Cache-Control': REVALIDATE } }, (err) => { if (err) next(); });
  });

  router.use(express.static(dir, {
    index: false,
    redirect: false,
    dotfiles: 'ignore',
    cacheControl: false,
    setHeaders: (res, file) => {
      const assets = path.join(dir, 'assets') + path.sep;
      res.setHeader('Cache-Control', file.startsWith(assets) ? IMMUTABLE : REVALIDATE);
    },
  }));

  // The single-page fallback (wrangler.jsonc's not_found_handling): an
  // address without a file extension is one of the app's own routes.
  router.get(/^[^.]*$/, (_req, res, next) => {
    res.sendFile('index.html', { root: dir, headers: { 'Cache-Control': REVALIDATE } }, (err) => { if (err) next(); });
  });

  return router;
}

// Files are always sent relative to `dir` (`root`): send() refuses a path
// with a dot folder in it, and installs live under ~/.local/share.
