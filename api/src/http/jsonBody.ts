import type { NextFunction, Request, Response } from 'express';
import { sendError } from './errors.js';

// What answers before a login (server.ts: /auth, /identity, /ssh-access,
// the built-in modules' open routes, push's keyed notice routes) takes a
// write only with a JSON body. A web page the person happens to open can
// send text/plain, a form or a typeless Blob to http://127.0.0.1:<port>
// without the browser asking first (a "simple" request), and even unread
// it would count as a failed sign-in and lock everyone out. JSON from
// another origin needs a CORS preflight, which only an allowed frontend
// passes. So any other body is a 415 json_required before anything else
// looks at it; a write with no body at all (signing out, the Mac app
// asking for a code) carries nothing and goes on.

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// The header itself, not req.is: that one says null for a JSON-typed write with no body.
const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

function hasBody(req: Request): boolean {
  const length = req.headers['content-length'];
  return req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
}

export function requireJsonBody(req: Request, res: Response, next: NextFunction): void {
  if (!WRITES.has(req.method)) {
    next();
    return;
  }
  const type = req.headers['content-type'];
  if (type !== undefined ? JSON_TYPE.test(type) : !hasBody(req)) {
    next();
    return;
  }
  sendError(res, 415, 'json_required', 'this route takes a JSON body (Content-Type: application/json)');
}
