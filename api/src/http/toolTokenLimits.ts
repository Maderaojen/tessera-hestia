import type { NextFunction, Request, Response } from 'express';
import { isLocalToolRequest, sessionAccountForRequest } from '../auth/index.js';
import { sendError } from './errors.js';

// What the local tool token may not do: the one list (server.ts runs it
// right behind requireAuth, for every route below the login).
//
// The token is the hestia command's (auth/index.ts issueLocalToolToken): a file
// only this user can read. Anything running as this user can read it, an
// agent in a tmux pane included, so it must not reach what changes who can
// reach this host or whether Hestia runs here at all. Those take a real
// person's login (403 login_required, as routes/login-guard.ts's
// requireLogin answers); the command does none of them over the API:
// - removing or upgrading Hestia (the app's 這台主機; the installer and
//   `hestia upgrade` run on their own, not through the backend);
// - remote control: the pairing commands (`connect`, `pair`,
//   `ssh-authorize`, cli/remoteControlAsk.ts) turn it on before showing a
//   code, which the token may still do (it can mint a pairing code anyway,
//   routes/auth.ts); turning it off, or the older 讓誰連進來
//   (PUT /host-access), takes a login;
// - the way in from outside (`hestia connect --outside` writes its file
//   directly, ssh-access/outsideAddress.ts).
// Routes a module guards itself with requireLogin (the ledger's decisions,
// device approval's) stay where they are.

export type ToolTokenRule = {
  method: string;
  /** Matched against the path below /api. */
  path: RegExp;
  /** What the test and this header call it. */
  example: { method: string; path: string };
  /** A request the token may still make on this route. */
  allows?: (req: Request) => boolean;
};

export const TOOL_TOKEN_REFUSED: readonly ToolTokenRule[] = [
  { method: 'POST', path: /^\/host-install\/uninstall\/?$/, example: { method: 'POST', path: '/host-install/uninstall' } },
  { method: 'POST', path: /^\/host-install\/upgrade\/?$/, example: { method: 'POST', path: '/host-install/upgrade' } },
  {
    method: 'PUT', path: /^\/remote-control\/?$/, example: { method: 'PUT', path: '/remote-control' },
    allows: (req) => (req.body as { on?: unknown } | undefined)?.on === true,
  },
  { method: 'PUT', path: /^\/host-access\/?$/, example: { method: 'PUT', path: '/host-access' } },
  { method: 'PUT', path: /^\/ssh-access\/outside\/?$/, example: { method: 'PUT', path: '/ssh-access/outside' } },
];

export function toolTokenLimits(req: Request, res: Response, next: NextFunction): void {
  // A login decides for itself; only the token alone is limited.
  if (sessionAccountForRequest(req) || !isLocalToolRequest(req)) {
    next();
    return;
  }
  const rule = TOOL_TOKEN_REFUSED.find((each) => each.method === req.method && each.path.test(req.path));
  if (!rule || rule.allows?.(req)) {
    next();
    return;
  }
  sendError(res, 403, 'login_required', 'only the user\'s own login can do this, not the local tool token');
}
