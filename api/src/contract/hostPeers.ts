// Tokens another host reads this one with (ADR 0064 §12; docs/specs/host-peers.md):
// the user's own login gives one out per peer host, the peer sends it as
// `Authorization: Bearer <token>`, and with it reads GET /host-peers/status
// and, second layer, this host's dialogue archive (the manifest and one
// file at a time) — nothing else. It is no login: every other route
// answers it 401 not_authenticated, reads included. Taking it back ends it
// at the very next request.
//
// The other side (second layer): the hosts this one reads (its sources),
// each with the token the other gave, copied every so often into the
// read-only copies the backend reads. The app
// pairs two hosts it holds a login on in one tap: a token from one, given
// to the other as a source.
//
// Optional and removable as a whole: an extension
// (api/src/extensions/host-peers/), GET /meta listing HOST_PEERS_CAPABILITY
// (first layer) and HOST_PEERS_DIALOGUE_CAPABILITY (second) while it is there.

export const HOST_PEERS_MODULE_ID = 'host-peers';
export const HOST_PEERS_CAPABILITY = 'host_peers';
/** The second layer: the dialogue routes for a token, and the sources (pairing in one tap). */
export const HOST_PEERS_DIALOGUE_CAPABILITY = 'host_peers_dialogue';
/** A token may be given for a module's share too (`scopes`), read at GET /host-peers/share/<id>/<what>. */
export const HOST_PEERS_SHARES_CAPABILITY = 'host_peers_shares';
export type HostPeersCapability = typeof HOST_PEERS_CAPABILITY | typeof HOST_PEERS_DIALOGUE_CAPABILITY | typeof HOST_PEERS_SHARES_CAPABILITY;

/** What a token starts with, so a log or a person can tell one from a login's. */
export const HOST_PEER_TOKEN_PREFIX = 'hestia-peer.';

/** The most characters a peer's name may have. */
export const HOST_PEER_LABEL_MAX = 60;

/** Its own error codes, as an optional module's (contract/errors.ts): a client that doesn't know one shows `message`. */
export const HOST_PEERS_ERROR_CODES = [
  // No peer token, or one that was never given out or has been taken back.
  'host_peer_token_invalid',
  // A peer token only reads: anything but GET on its path.
  'host_peer_read_only',
  // Taking back a token that isn't there.
  'host_peer_unknown',
  // A local-only account's login: it may not open a way in from elsewhere.
  'host_peer_local_only',
  // A file the token asked for that isn't one of the archive's (outside it, a link, another kind, gone).
  'host_peer_file_unknown',
  // Removing a source that isn't there.
  'host_peer_source_unknown',
  // Adding a source, or reading one: the other host can't be reached (network, timeout, not Hestia).
  'host_peer_unreachable',
  // The other host refused the token: never given, or taken back there.
  'host_peer_token_refused',
  // The other host's remote control is off: it lets no other device or host in.
  'host_peer_remote_off',
  // The other host is too old to serve its conversations (no second layer).
  'host_peer_outdated',
  // The other host answered something that isn't what the contract says.
  'host_peer_bad_answer',
  // The token wasn't given for that share (every token from before shares).
  'host_peer_scope_missing',
  // No such share on that host now: its module isn't there, or is turned off.
  'host_peer_share_unknown',
  // Writing the copy on this host failed (disk full, permissions).
  'host_peer_write_failed',
] as const;
export type HostPeersErrorCode = (typeof HOST_PEERS_ERROR_CODES)[number];

/** A token given out, without the token itself (which is shown once, when given out). */
export type HostPeer = {
  id: string;
  label: string;
  createdAt: number;
  /** The modules' shares it may read besides (2026-12-24, only added); absent: none — never given one later. */
  scopes?: string[];
};

/** A share's name, as a token's scope and in the address. */
export const HOST_PEER_SCOPE = /^[a-z][a-z0-9-]{0,31}$/;
/** The most shares one token is given for. */
export const HOST_PEER_SCOPES_MAX = 8;

/** POST /host-peers (the user's own login). */
export type HostPeerCreateRequest = { label: string; /** Shares it may read besides; each must be one this host offers. */ scopes?: string[] };
/** 201: the token, the only time it is shown. */
export type HostPeerCreated = { peer: HostPeer; token: string };

/** GET /host-peers (the user's own login): every token not taken back, oldest first. */
export type HostPeerList = { peers: HostPeer[] };

/** DELETE /host-peers/:id (the user's own login): 204, or 404 host_peer_unknown. */

/**
 * GET /host-peers/status (a peer token only): this host as the peer may
 * see it. Version 1 says who the host is and which token asked; the
 * summary of its work comes in the next layer (ADR 0064 §12), only added.
 */
export type HostPeerStatus = { v: 1; name: string; peer: HostPeer; at: number; installId?: string };

/** The most bytes one archive file served may have; a bigger one is left out of the manifest. */
export const HOST_PEER_FILE_MAX_BYTES = 64 * 1024 * 1024;

/** One file of the archive, by its path under the archive's root ('/'-separated). */
export type HostPeerArchiveFile = { path: string; size: number; mtimeMs: number };

/**
 * GET /host-peers/dialogue/manifest (a peer token only): what a copy needs: this host's projects (with their root
 * and normalized git remote, contract/gitRemote.ts), its sessions' folders
 * by tmux, and every file of its own archive (*.jsonl, *.recap.json).
 */
export type HostPeerManifest = {
  v: 1;
  name: string;
  installId: string;
  at: number;
  projects: { id: string; name: string; path: string | null; remote: string | null; deletedAt?: string }[];
  folders: Record<string, { projectId?: string; cwd?: string }>;
  files: HostPeerArchiveFile[];
};

/** GET /host-peers/dialogue/file?path=<path> (a peer token only): the file's bytes, or 404 host_peer_file_unknown. */
export const HOST_PEER_FILE_ROUTE = '/host-peers/dialogue/file';
export const HOST_PEER_MANIFEST_ROUTE = '/host-peers/dialogue/manifest';
export const HOST_PEER_STATUS_ROUTE = '/host-peers/status';
/**
 * GET /host-peers/share/<id>/<what>?… (a peer token given for `<id>`): what
 * a module shares, as JSON. 403 host_peer_scope_missing for a token not
 * given for it, 404 host_peer_share_unknown when the share isn't there.
 */
export const HOST_PEER_SHARE_ROUTE = '/host-peers/share';

/** Why the last read of a source didn't get through (one of the codes above). */
export type HostPeerSourceError = { code: HostPeersErrorCode; at: number };

/**
 * A host this one reads (GET /host-peers/sources, the user's own login):
 * never the token. `installId` is the other install's (its copy's folder is
 * named by it, so a rename doesn't start another copy); `remotePeerId` the
 * id of the token on the other host, for taking it back there.
 */
export type HostPeerSource = {
  id: string;
  label: string;
  url: string;
  installId: string;
  remoteName: string;
  remotePeerId: string;
  addedAt: number;
  /** The shares its token was given for, as the other host said when it was added (2026-12-24, only added); absent: none. Kept so pairing again asks for the same. */
  scopes?: string[];
  /** The last read that got through, and how many files it brought. */
  lastPulledAt: number | null;
  lastPulledFiles: number | null;
  /** The last read's problem; null when the last read got through. */
  lastError: HostPeerSourceError | null;
};

/** GET /host-peers/sources. */
export type HostPeerSourceList = { sources: HostPeerSource[] };

/**
 * POST /host-peers/sources (the user's own login): read the host at `url`
 * with `token` (one it gave out). This host asks it at once (its status):
 * 201 with the source when it answers, else 502 host_peer_unreachable,
 * 401 host_peer_token_refused, 403 host_peer_remote_off, 409
 * host_peer_outdated. The same install again replaces its token.
 */
export type HostPeerSourceCreateRequest = { url: string; label: string; token: string };

/** DELETE /host-peers/sources/:id (the user's own login): 204, or 404 host_peer_source_unknown. The copy already made stays. */
