// Who gets in at all: the first thing every request meets after the DNS
// rebinding check and CORS (server.ts createApp), for /api and the pages
// alike. It looks at two things, both on the server:
// - the way the request came (access.ts reachedBy): this computer always
//   gets this far; the tailnet and the SSH listener only while remote
//   control is on; any other relay never (403 `host_access_denied`, as
//   before remote control);
// - the scope of the login it carries (auth/index.ts requestScope): while remote
//   control is off a 'remote' login is turned away whichever way it came,
//   because an app whose SSH line hasn't moved to the SSH listener yet
//   still reaches the backend as this computer.
// Turned away with 403 `remote_control_off`, CORS headers already on, so
// the device can read why — /auth/status too, which tells a device "the
// host is there, remote control is off" apart from "can't reach it".
//
// Turning it off also ends what is still open from a device it now turns
// away (the event streams): otherwise a phone already connected would keep
// getting the host until it reconnected. After the reply that turned it
// off has gone out (setImmediate), so the device that did it hears back.
import type { RequestHandler, Response } from 'express';
import { requestScope } from '../auth/index.js';
import type { LoginScope } from '../contract/remoteControl.js';
import { sendError } from '../http/errors.js';
import { reachedBy, wayAllowed, type ReachedBy } from './access.js';
import type { RemoteControlStore } from './store.js';

/** Whether a request this way, with a login of this scope, is remote: what turning remote control off turns away. */
export function isRemote(way: ReachedBy, scope: LoginScope | null): boolean {
  return way !== 'thisComputer' || scope === 'remote';
}

export function remoteControlGate(store: RemoteControlStore, warn: (message: string) => void = console.warn): RequestHandler {
  const open = new Set<{ remote: boolean; res: Response }>();
  // Said once per kind until the setting changes, not on every retry.
  const said = new Set<string>();
  store.onChange((control) => {
    said.clear();
    if (control.on) return;
    setImmediate(() => {
      for (const entry of open) if (entry.remote) entry.res.destroy();
    });
  });
  const tell = (kind: string, message: string) => {
    if (said.has(kind)) return;
    said.add(kind);
    warn(message);
  };
  return async (req, res, next) => {
    const way = reachedBy(req);
    const scope = requestScope(req);
    const remote = isRemote(way, scope);
    if (remote) {
      try {
        await store.refresh();
      } catch {
        // A look that failed decides nothing: the setting as it is.
      }
    }
    const control = store.current();
    if (way === 'other') {
      tell('other', `[remote-control] host_access_denied: a request through another relay (${req.method} ${req.path}); only this computer (an SSH tunnel arrives as it) and Tailscale get in`);
      sendError(res, 403, 'host_access_denied', 'this host only lets in this computer (an SSH tunnel arrives as it) and, with remote control on, Tailscale');
      return;
    }
    if (!wayAllowed(control, way) || (remote && !control.on)) {
      tell(way, `[remote-control] remote_control_off: a ${way === 'tailnet' ? 'request from the tailnet' : way === 'ssh' ? 'request through an SSH forward' : 'remote login'} (${req.method} ${req.path}); remote control is off`);
      sendError(res, 403, 'remote_control_off', 'remote control is off on this host');
      return;
    }
    const entry = { remote, res };
    open.add(entry);
    res.on('close', () => open.delete(entry));
    next();
  };
}
