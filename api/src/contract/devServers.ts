// The dev servers running on a host: which
// ports are taken, by what, started from which session. A built-in
// module, api/src/extensions/dev-servers/, with its routes under
// /api/dev-servers; GET /meta lists DEV_SERVERS_CAPABILITY while it is
// there. Read only when asked (each GET scans, a few seconds kept).
//
// Three tiers (the user's 「三層篩選」):
// 1. `servers` with `tier: 'session'`: the listening process descends
//    from a Hestia session's tmux pane (the session itself or an agent in
//    it started it). Recorded on the host the first time it is seen, so
//    the link to its source session stays after the session ends.
// 2. `others`: every other listener of this user that looks like HTTP and
//    isn't a known service (Hestia itself, Tailscale, the system's own…):
//    the app folds them under 「其他 N 個」.
// 3. `servers` with `tier: 'adopted'`: one of `others` the user took in
//    (POST /dev-servers/adopt) with a name and a project; kept per host.
//
// Reaching a server from elsewhere (the
// user's 「一定要port forward過來」): `share` is the host's — 分享到 tailnet
// makes the host's Tailscale serve it at an HTTPS tailnet address
// (POST/DELETE /dev-servers/:id/share), only ever when the user asks. An
// SSH forward to the Mac app (轉發到這台) is the app's own: it never comes
// from the host, and the app adds its address itself (reach 'tunnel').
//
// Versioned: DEV_SERVERS_VERSION is the report's format. Fields are only
// added within a version; an app reads a field it doesn't know as absent.
// 2 (2026-11-11): `servers[].share`, `tailnet`, the reach 'tailnet' (and
// 'tunnel', the app's own), the share routes — only added; an app of
// version 1 shows a tailnet address as one more link.

export const DEV_SERVERS_MODULE_ID = 'dev-servers';
export const DEV_SERVERS_CAPABILITY = 'dev_servers';
export type DevServersCapability = typeof DEV_SERVERS_CAPABILITY;
export const DEV_SERVERS_VERSION = 2;

/** The longest name a dev server takes. */
export const DEV_SERVER_NAME_MAX = 80;

/**
 * Who can reach a port: `loopback`, only this machine (127.0.0.1, ::1, an
 * interface `lo`); `all`, every address the machine has (0.0.0.0, ::, *);
 * `address`, one other address (a LAN or tailnet one).
 */
export type DevServerExposure = 'loopback' | 'all' | 'address';

export type DevServerPort = { port: number; address: string; exposure: DevServerExposure };

/**
 * Who an address works for. `host`: a browser on the host itself
 * (localhost). `tailnet`: every device of the host's tailnet (a share,
 * https). `tunnel`: this Mac, over the app's SSH forward — the app's own,
 * never in a host's report. An app shows only the reaches it knows.
 */
export type DevServerReach = 'host' | 'tailnet' | 'tunnel';

/** An address to open it at. */
export type DevServerUrl = { url: string; reach: DevServerReach };

/**
 * A share to the tailnet (分享到 tailnet): the host's Tailscale serves
 * `url` (https, on the tailnet only) and passes it to the server's `port`
 * on the host. Kept while the host's serve has it; a server that stopped
 * keeps its share until the user stops it (its address then answers
 * nothing).
 */
export type DevServerShare = { url: string; port: number; httpsPort: number; createdAt: string };

/**
 * Whether this host can share to its tailnet: `ready`, or why not —
 * `not_installed` (no Tailscale that answers), `not_running` (logged out,
 * stopped), `no_https` (the tailnet has no HTTPS certificates: an admin
 * turns them on in Tailscale's console).
 */
export type DevServersTailnet = { state: 'ready' } | { state: 'unavailable'; reason: 'not_installed' | 'not_running' | 'no_https' };

/**
 * The session a dev server came from: its id, its title as last seen, and
 * whether it is still there (not in the trash, not deleted). `agent`: the
 * program between the session's pane and the server (`claude`, `codex`)
 * when one is — an agent of the session started it, not the user's shell.
 */
export type DevServerSource = { sessionId: string; title: string; projectId: string | null; alive: boolean; agent: string | null };

export type DevServerTier = 'session' | 'adopted';

/** A recorded dev server (tiers 1 and 3), running or not. */
export type DevServer = {
  /** The host's record id: stable while the record is kept. */
  id: string;
  tier: DevServerTier;
  /** The user's name, else one made from the program and folder. */
  name: string;
  /** Whether `name` is the user's own. */
  named: boolean;
  running: boolean;
  pid: number | null;
  /** The program's name (`node`, `python3`). */
  program: string | null;
  /** Its whole command line, as last seen. */
  command: string | null;
  cwd: string | null;
  projectId: string | null;
  projectName: string | null;
  /** Its ports now (running), else as last seen. */
  ports: DevServerPort[];
  startedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** The session (or agent in it) that started it — the link the user asked to keep. */
  source: DevServerSource | null;
  /**
   * Its own dev-server session, once that session kind exists: the session that runs it, as opposed to
   * `source`, the one that started it. Null for every server until then.
   */
  ownSessionId: string | null;
  urls: DevServerUrl[];
  /** Its share to the tailnet, if the user shared it. Version 2. */
  share: DevServerShare | null;
};

/** A listener of tier 2, not recorded: what 「收進來」 takes by `key`. */
export type DevServerOther = {
  /** `<pid>` while it runs: what POST /dev-servers/adopt names. */
  key: string;
  pid: number;
  program: string | null;
  command: string | null;
  cwd: string | null;
  ports: DevServerPort[];
  startedAt: string | null;
  /** The project whose folder holds its cwd, for the adopt form to start with. */
  suggestedProjectId: string | null;
  urls: DevServerUrl[];
};

/** GET /dev-servers[?session=<id>]: with `session`, only the servers that session started. */
export type DevServersReport = {
  version: typeof DEV_SERVERS_VERSION;
  /** False where the host can't list its listening ports (no reader on its platform). */
  supported: boolean;
  servers: DevServer[];
  others: DevServerOther[];
  /** Left out altogether, by why: another user's or the system's, a known service, not HTTP. */
  hidden: { foreign: number; known: number; notHttp: number };
  /** The host's projects, for picking one (the page may be about another host than the app's). */
  projects: { id: string; name: string }[];
  /** Whether 分享到 tailnet is offered on this host. Version 2. */
  tailnet: DevServersTailnet;
  readAt: string;
};

/** POST /dev-servers/adopt → the new DevServer. */
export type AdoptDevServer = { key: string; name: string; projectId: string | null; sourceSessionId?: string | null };

/** PATCH /dev-servers/:id → the DevServer. `name: null` goes back to the made-up name. */
export type UpdateDevServer = { name?: string | null; projectId?: string | null };

/**
 * POST /dev-servers/:id/share → the DevServer with its share (201; 200
 * when it already was). Only the user's own login (403 login_required for
 * the local tool token): an agent never opens a port to the tailnet. 409
 * `dev_server_not_running`, `dev_server_not_web` (no HTTP on its ports),
 * `tailnet_unavailable` (params.reason as DevServersTailnet's); 502
 * `tailnet_share_failed` when Tailscale refused.
 * DELETE /dev-servers/:id/share → the DevServer without it: removes only
 * the serve mapping this share made (another one on that port is left as
 * it is); 404 when it has none.
 */
export type DevServerShareErrorCode = 'dev_server_not_running' | 'dev_server_not_web' | 'tailnet_unavailable' | 'tailnet_share_failed';

/** DELETE /dev-servers/:id: forgets the record, stopping its share first (a running tier-1 one is recorded again on the next look). */
export type DevServerForgotten = { id: string };
