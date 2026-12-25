import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  HOST_PEER_FILE_MAX_BYTES, HOST_PEER_LABEL_MAX, HOST_PEER_SCOPE, HOST_PEER_SCOPES_MAX,
  type HostPeer, type HostPeerCreated, type HostPeerList, type HostPeerManifest, type HostPeersErrorCode, type HostPeerSource,
  type HostPeerSourceList, type HostPeerStatus,
} from '../../contract/hostPeers.js';
import type { ModuleHost, ModulePeerShare } from '../../module-host/types.js';
import type { CheckedPeer, PeerFailure } from './pull.js';
import { tokenPeerId, type HostPeerSourceStore } from './sources.js';
import type { HostPeerStore } from './store.js';

// The two halves (第二層):
// - open, in front of the login: for a peer token, GET /status, the
//   dialogue archive (/dialogue/manifest, /dialogue/file?path=) and, only
//   when it was given for one, a module's share (/share/<id>/<what>). Its "read only" is the shape of the thing, not a list of what is
//   forbidden: the token is checked here and nowhere else, so on every
//   other route it is no login at all (401 not_authenticated), and here
//   anything but GET is 405 host_peer_read_only.
// - signed in: giving tokens out, listing and taking them back, and the
//   hosts this one reads (/sources), for the user's own login only (not
//   the local tool token a CLI holds, not a local-only account's): letting
//   another host in, or reading one, is the user's call.

export type HostPeersDeps = {
  store: HostPeerStore;
  /** This host's name as the peer sees it. */
  name: () => string;
  bearerToken: ModuleHost['auth']['bearerToken'];
  account: ModuleHost['auth']['account'];
  requireLogin: ModuleHost['auth']['requireLogin'];
  http: ModuleHost['http'];
  /** This install's id (GET /meta identity); '' when it can't be read. */
  installId: () => string;
  /** This host's archive as a peer reads it; absent, the dialogue routes answer 404. */
  shared: NonNullable<ModuleHost['dialogue']>['shared'] | null;
  sources: HostPeerSourceStore;
  /** What a module of this host shares by that name (ModuleHost.peers); null: none. */
  offered(id: string): ModulePeerShare | null;
  /** Asks the host at `url` with `token` who it is (pull.ts checkPeer). */
  checkPeer(url: string, token: string): Promise<CheckedPeer | PeerFailure>;
  /** A backend address (https, or http to this machine), tidied; null when it isn't one (ModuleHost.pairing.backendUrl). */
  backendUrl(input: string): string | null;
  /** A source was added: read it soon. */
  added(source: HostPeerSource): void;
  now?: () => number;
};

const createSchema = z.object({ label: z.string().trim().min(1).max(HOST_PEER_LABEL_MAX), scopes: z.array(z.string().regex(HOST_PEER_SCOPE)).max(HOST_PEER_SCOPES_MAX).optional() });
const sourceSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  label: z.string().trim().min(1).max(HOST_PEER_LABEL_MAX),
  token: z.string().min(1).max(512),
});

/** What a failed check of a new source is answered with. */
const SOURCE_REFUSALS: Partial<Record<HostPeersErrorCode, number>> = {
  host_peer_token_refused: 401, host_peer_remote_off: 403, host_peer_outdated: 409,
};

export function createHostPeersRouters(deps: HostPeersDeps): { open: Router; signedIn: Router } {
  const { store, requireLogin } = deps;
  const now = deps.now ?? Date.now;
  const fail = (res: Response, status: number, code: HostPeersErrorCode, message: string): void => deps.http.sendError(res, status, code, message);
  // Every answer waits for the tokens to be read: none is judged against an empty list.
  const ready = (_req: Request, _res: Response, next: NextFunction): void => {
    Promise.all([store.ready(), deps.sources.ready()]).then(() => next(), next);
  };

  const open = Router();
  // Every open route: a peer token not taken back, GET and HEAD only; the
  // peer it is goes on res.locals.peer.
  const peerRead = (req: Request, res: Response, next: NextFunction): void => {
    const peer = store.verify(deps.bearerToken(req));
    if (!peer) {
      fail(res, 401, 'host_peer_token_invalid', 'not a host peer token, or one taken back');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      fail(res, 405, 'host_peer_read_only', 'a host peer token only reads');
      return;
    }
    res.locals.peer = peer;
    next();
  };
  open.all('/status', ready, peerRead, (_req, res) => {
    const installId = deps.installId();
    res.json({ v: 1, name: deps.name(), peer: res.locals.peer as HostPeer, at: now(), ...(installId ? { installId } : {}) } satisfies HostPeerStatus);
  });
  // The dialogue archive (第二層), where the host serves one.
  const archived = (_req: Request, res: Response, next: NextFunction): void => {
    if (!deps.shared) {
      fail(res, 404, 'host_peer_file_unknown', 'this host serves no conversations');
      return;
    }
    next();
  };
  open.all('/dialogue/manifest', ready, peerRead, archived, async (_req, res, next) => {
    try {
      const shared = deps.shared!;
      const [{ projects, folders }, files] = await Promise.all([shared.describe(), shared.files()]);
      res.json({
        v: 1, name: deps.name(), installId: deps.installId(), at: now(), projects, folders,
        files: files.filter((file) => file.size <= HOST_PEER_FILE_MAX_BYTES),
      } satisfies HostPeerManifest);
    } catch (error) {
      next(error);
    }
  });
  open.all('/dialogue/file', ready, peerRead, archived, async (req, res, next) => {
    try {
      const body = await deps.shared!.read(req.query.path, HOST_PEER_FILE_MAX_BYTES);
      if (!body) {
        fail(res, 404, 'host_peer_file_unknown', 'no such file in the archive');
        return;
      }
      res.type('application/octet-stream').send(body);
    } catch (error) {
      next(error);
    }
  });

  // A module's share: only a token given for it. Whether the share is there is said only to such a token.
  open.all('/share/:id/:what', ready, peerRead, async (req, res, next) => {
    const { id, what } = req.params as { id: string; what: string };
    if (!(res.locals.peer as HostPeer).scopes?.includes(id)) {
      fail(res, 403, 'host_peer_scope_missing', 'this token was not given for that');
      return;
    }
    try {
      const query = Object.fromEntries(Object.entries(req.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      const body = await deps.offered(id)?.answer(what, query) ?? null;
      if (body === null) {
        fail(res, 404, 'host_peer_share_unknown', 'nothing shared by that name');
        return;
      }
      res.json(body);
    } catch (error) {
      next(error);
    }
  });

  const signedIn = Router();
  signedIn.use(requireLogin, ready);
  signedIn.get('/', (_req, res) => {
    res.json({ peers: store.list() } satisfies HostPeerList);
  });
  signedIn.post('/', async (req, res, next) => {
    if (deps.account(req)?.localOnly !== false) {
      fail(res, 403, 'host_peer_local_only', 'a local-only account cannot let another host in');
      return;
    }
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      deps.http.sendError(res, 400, 'invalid_request', `label: 1 to ${HOST_PEER_LABEL_MAX} characters`);
      return;
    }
    const scopes = parsed.data.scopes ?? [];
    const missing = scopes.find((scope) => !deps.offered(scope));
    if (missing !== undefined) {
      fail(res, 404, 'host_peer_share_unknown', `this host shares nothing called ${missing}`);
      return;
    }
    try {
      res.status(201).json((await store.issue(parsed.data.label, now(), scopes)) satisfies HostPeerCreated);
    } catch (error) {
      next(error);
    }
  });
  signedIn.delete('/:id', async (req, res, next) => {
    try {
      if (!(await store.revoke(req.params.id!))) {
        fail(res, 404, 'host_peer_unknown', 'no such host peer token');
        return;
      }
      res.status(204).end();
    } catch (error) {
      // Already refused in memory; only writing it down failed (the error handler logs it).
      next(error);
    }
  });

  // The hosts this one reads (第二層).
  signedIn.get('/sources', (_req, res) => {
    res.json({ sources: deps.sources.list() } satisfies HostPeerSourceList);
  });
  signedIn.post('/sources', async (req, res, next) => {
    if (deps.account(req)?.localOnly !== false) {
      fail(res, 403, 'host_peer_local_only', 'a local-only account cannot have this host read another');
      return;
    }
    const parsed = sourceSchema.safeParse(req.body);
    const url = parsed.success ? deps.backendUrl(parsed.data.url) : null;
    if (!parsed.success || !url || !tokenPeerId(parsed.data.token)) {
      deps.http.sendError(res, 400, 'invalid_request', `url: a backend address; label: 1 to ${HOST_PEER_LABEL_MAX} characters; token: a host peer token`);
      return;
    }
    try {
      const checked = await deps.checkPeer(url, parsed.data.token);
      if (!checked.ok) {
        fail(res, SOURCE_REFUSALS[checked.code] ?? 502, checked.code, 'the other host did not take the token');
        return;
      }
      if (checked.installId === deps.installId()) {
        deps.http.sendError(res, 400, 'invalid_request', 'that is this host');
        return;
      }
      const source = await deps.sources.add({ label: parsed.data.label, url, installId: checked.installId, remoteName: checked.name, token: parsed.data.token, scopes: checked.scopes }, now());
      deps.added(source);
      res.status(201).json(source);
    } catch (error) {
      next(error);
    }
  });
  signedIn.delete('/sources/:id', async (req, res, next) => {
    try {
      if (!(await deps.sources.remove(req.params.id!))) {
        fail(res, 404, 'host_peer_source_unknown', 'no such host read');
        return;
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });
  return { open, signedIn };
}
