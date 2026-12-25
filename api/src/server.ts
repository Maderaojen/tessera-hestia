import { createTranscriptRetentionRouter } from './routes/transcript-retention.js';
import { compressJson } from './http/compress.js';
import { requireJsonBody } from './http/jsonBody.js';
import { toolTokenLimits } from './http/toolTokenLimits.js';
import { turnProcessRouter } from './routes/turn-process.js';
import { exitScreenRouter } from './routes/exit-screen.js';
import express, { Router, type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { accountForRequest, answerToolChallenge, isLocalRequest, mediaTokenAccount, authenticateStreamRequest } from './auth/index.js';
import { APP_WEBVIEW_ORIGINS, COMMAND_NAME, DEFAULT_CORS_ALLOWED_ORIGINS } from './config.js';
import { identityRouter, stateDirInstallId } from './identity/index.js';
import { sshAccessRouter } from './ssh-access/router.js';
import { cameOverSsh } from './ssh-forward/listener.js';
import { deviceKeyRouter, type DeviceKeyRouterDeps } from './ssh-access/deviceKeyRouter.js';
import { idempotency } from './http/idempotency.js';
import { IDEMPOTENCY_HEADER } from './contract/idempotency.js';
import type { ApiHealth } from './contract/meta.js';
import { createUsageAnalyticsRouter } from './usage-analytics/router.js';
import { accountStatusRouter } from './routes/account-status.js';
import { delegationSettingsRouter, delegationsRouter, sessionDelegationRouter } from './routes/delegation.js';
import { permissionModeSettingsRouter, sessionPermissionModesRouter } from './routes/permission-modes.js';
import { forksRouter } from './routes/forks.js';
import { authRouter } from './routes/auth.js';
import { eventsRouter, sessionEventsStream, sessionListStream } from './routes/events.js';
import { fsRouter } from './routes/fs.js';
import { messagesRouter } from './routes/messages.js';
import { modelsRouter } from './routes/models.js';
import { metaRouter } from './routes/meta.js';
import { pairBackendUrl } from './device-joining/pairLink.js';
import { multiplexerMeta } from './multiplexer/index.js';
import { launchProfilesRouter } from './routes/launch-profiles.js';
import { paneRouter, paneStream } from './routes/pane.js';
import { streamRoute } from './streams/sse.js';
import { streamsRouter, type LiveStream } from './streams/mux.js';
import { terminalRouter } from './routes/terminal.js';
import { projectsRouter } from './routes/projects.js';
import { createPushNoticeKeyRouter, pushRouter } from './routes/push.js';
import { assistRouter } from './routes/assist.js';
import { repoRouter } from './routes/repo.js';
import { sessionsRouter } from './routes/sessions.js';
import { sessionFilesRouter } from './routes/session-files.js';
import { subagentsRouter } from './routes/subagents.js';
import { keptUploadsRouter, noteUploadsRouter, uploadsRouter } from './routes/uploads.js';
import { folderAccessRouter } from './routes/folderAccess.js';
import { sendError } from './http/errors.js';
import { interfaceLocale, rememberInterfaceLocale } from './i18n/http.js';
import type { HestiaModule, ModuleRoute } from './module-host/types.js';
import { wireSpawn } from './spawn/wiring.js';
import { PermissionPending } from './host-platform/protected-folders.js';
import { hostnameOf } from './http/hostname.js';
import { reporterOf, reportTokenGate, reportTokensRouter, type ReportTokenStore, type ReportsTaken } from './report-tokens/index.js';
import { projectOfFolder } from './contract/projectFolders.js';
import { listProjects } from './project-store/index.js';
import { hostAccessRouter, remoteControlGate, remoteControlRouter, type RemoteControlStore, type WayDeps } from './remote-control/index.js';

// Credentials that may ride in a URL, each opening only its own routes
// (paths relative to /api, matched case-sensitively and without a trailing
// slash, so anything Express would route more loosely is just refused):
// - ?ticket= opens a live stream (auth/index.ts's issueStreamTicket), since an
//   EventSource can't send the bearer header;
// - ?media= reads an upload (auth/mediaTokens.ts's issueMediaToken), since an
//   <img> can't either.
// Neither is a substitute for a login anywhere else, and only GET.
// GET /streams carries any of them (streams/mux.ts, capability stream_mux).
export const STREAM_PATH = /^\/(?:sessions\/(?:events|[^/]+\/(?:events|pane\/stream))|streams)$/;
// An image (`…/uploads/<file>`) or another file the composer attached
// (`…/uploads/<folder>/<name>`), a session's or a kept one's
// (`uploads/kept/…`); routes/uploads.ts decides what exists.
const MEDIA_PATH = /^\/(?:sessions\/[^/]+\/uploads\/(?:[^/]+\/)?[^/]+|notes\/uploads\/[^/]+|uploads\/kept\/(?:[^/]+\/)?[^/]+)$/;

// The live streams the optional modules declare (ModuleRoute.streams), as
// paths under /api; set by createApp.
let moduleStreamPaths: ReadonlySet<string> = new Set();
const isStreamPath = (path: string) => STREAM_PATH.test(path) || moduleStreamPaths.has(path);

function urlCredentialAccount(req: Request): ReturnType<typeof accountForRequest> {
  if (req.method !== 'GET') return null;
  const { ticket, media } = req.query;
  if (isStreamPath(req.path)) return authenticateStreamRequest(req, typeof ticket === 'string' ? ticket : undefined);
  if (typeof media === 'string' && MEDIA_PATH.test(req.path)) return mediaTokenAccount(media, isLocalRequest(req));
  return null;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  // Let in as a report already, and only as one (report-tokens/gate.ts).
  if (reporterOf(req)) {
    next();
    return;
  }
  const account = req.method === 'GET' && isStreamPath(req.path)
    ? urlCredentialAccount(req)
    : accountForRequest(req) ?? urlCredentialAccount(req);
  if (account) {
    next();
    return;
  }
  sendError(res, 401, 'not_authenticated', 'not authenticated');
}

// Frontends live on other origins than this API (the official web
// frontend, the Hestia app, a self-hosted copy), so the browser only lets
// them read its answers when CORS names their origin — an explicit
// allowlist, never a wildcard.
//
// Each backend serves whichever frontends its owner points at it, so the
// list comes from CORS_ALLOWED_ORIGINS (comma-separated; the installer
// writes it). Unset or blank (as .env.example leaves it) means config.ts's
// defaults: the app WebViews. A list replaces
// them whole. A "*" entry is dropped rather than honored: any site on the
// internet could then read this API's answers from a browser that holds a
// login.
const DEFAULT_ALLOWED_ORIGINS = DEFAULT_CORS_ALLOWED_ORIGINS;

/** Where other devices reach this install (GET /meta `addresses`): HESTIA_PUBLIC_URL when it is an https address. */
export function publicAddresses(raw: string | undefined = process.env.HESTIA_PUBLIC_URL): string[] {
  const url = raw ? pairBackendUrl(raw) : null;
  return url?.startsWith('https://') ? [url] : [];
}

export function allowedOrigins(env: string | undefined = process.env.CORS_ALLOWED_ORIGINS): Set<string> {
  if (env === undefined || env.trim() === '') return new Set(DEFAULT_ALLOWED_ORIGINS);
  const origins = new Set<string>();
  for (const raw of env.split(',')) {
    // An origin never has a path; tolerate the trailing slash people paste.
    const origin = raw.trim().replace(/\/+$/, '');
    if (!origin) continue;
    if (origin === '*') {
      console.warn('[cors] ignoring "*" in CORS_ALLOWED_ORIGINS — list each frontend origin explicitly');
      continue;
    }
    origins.add(origin);
  }
  return origins;
}

function corsFor(allowed: Set<string>) {
  return (req: Request, res: Response, next: NextFunction): void => cors(allowed, req, res, next);
}

function cors(allowed: Set<string>, req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (origin && allowed.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    // Logins are bearer tokens only (auth/index.ts), so no client needs
    // credentials mode. Other allowed web origins retain the historical
    // credential behavior; app WebViews always use bearer tokens and never need
    // cookies (including `https://localhost`, which any local site can use).
    if (!APP_WEBVIEW_ORIGINS.includes(origin)) res.setHeader('Access-Control-Allow-Credentials', 'true');
    // Tells any shared cache that the response varies by Origin — without
    // this, a cache could serve one origin's CORS headers to another.
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    // Authorization: the bearer token a cross-origin frontend sends
    // (routes/auth.ts's login hands it out); Idempotency-Key: a request
    // sent again counted once (idempotency_keys).
    res.setHeader('Access-Control-Allow-Headers', `Content-Type, Authorization, ${IDEMPOTENCY_HEADER}`);
    res.status(204).end();
    return;
  }
  next();
}

// DNS rebinding: a web page on some other site can point its own hostname
// at 127.0.0.1 and then talk to this API from the browser on this machine.
// That connection is direct loopback with no forwarding headers, so
// isLocalRequest treats it as local (local-only accounts, the local tool
// token) — but the browser still sends the page's own hostname as Host.
// So a request that counts as local must name a loopback host. Relayed
// requests are left alone: tailscale serve (or any relay) carries the
// public name (*.ts.net) and forwarding headers, so they are never treated
// as local anyway. The SSH listener is held to the same rule (it is never
// local, but nothing an app sends there names anything else: the app
// talks to its own end of the tunnel, 127.0.0.1:<port>).
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export { hostnameOf };

function requireLoopbackHostWhenLocal(req: Request, res: Response, next: NextFunction): void {
  if ((isLocalRequest(req) || cameOverSsh(req)) && !LOOPBACK_HOSTNAMES.has(hostnameOf(req.headers.host))) {
    sendError(res, 403, 'host_not_allowed', 'a local request must use a loopback Host (127.0.0.1 or localhost)');
    return;
  }
  next();
}

export type AppOptions = {
  // The optional modules loaded at startup (module-host/load.ts); none by default.
  modules?: readonly HestiaModule[];
  // Routes in front of the login, for built-in features only: main.ts passes
  // device-approval's (its open routes).
  // Deliberately not a HestiaModule field: an optional module (api/modules/*)
  // can't add a way in that skips the login.
  publicRoutes?: readonly ModuleRoute[];
  // This install's id (identity/): read from, or made in, STATE_DIR on first use by default.
  installId?: () => string;
  // The web frontend's pages beside /api, for the browser on this machine
  // (local-web/): main.ts passes them when there
  // is a web build; none by default, and then `/` is a 404 as it always was.
  pages?: RequestHandler | null;
  // 遠端控制 (remote-control/): main.ts always passes the host's, with what
  // 能從哪裡連 looks at. With it, every request first meets its gate, and
  // GET/PUT /api/remote-control (and the older /api/host-access) are there
  // behind the login. Without it (tests of other things), nothing is
  // turned away by the way it came or its login's scope.
  remoteControl?: { store: RemoteControlStore; ways: WayDeps } | null;
  // 連線方式 › 加上 (ssh-access/deviceKeyRouter.ts, capability
  // ssh_device_key): main.ts passes this machine's SSH (hostSshDeps) with
  // where the keys are recorded. Without it (tests of other things), there
  // are no such routes and nothing touches ~/.ssh.
  sshDevices?: DeviceKeyRouterDeps | null;
  // The tokens another host's scripts send their reports with
  // (report-tokens/): main.ts passes them. Without them such a token is no
  // credential at all.
  reportTokens?: { store: ReportTokenStore; taken: ReportsTaken } | null;
};


// A message sent to a CLI can be long (a pasted document or log): its
// route takes up to 5 MB. Every other body keeps Express's 100 KB default.
// The large one is read only behind the login and remote control's gate
// (createApp): nobody gets the API to parse 5 MB without being let in.
const MESSAGE_BODY_LIMIT = '5mb';
const MESSAGE_SEND_PATH = /^\/api\/sessions\/[^/]+\/messages\/?$/;
const MESSAGE_SEND_ROUTE = /^\/sessions\/[^/]+\/messages\/?$/;
const defaultBody = express.json();
const messageBody = express.json({ limit: MESSAGE_BODY_LIMIT });

// A body over its route's limit (body-parser's 'entity.too.large').
function isTooLarge(err: unknown): err is { type: 'entity.too.large'; limit: number } {
  return typeof err === 'object' && err !== null && (err as { type?: unknown }).type === 'entity.too.large';
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.round(bytes / 1024)} KB`;
}

// Hestia's own live streams (STREAM_PATH), each served at its own GET by
// its router and on GET /streams by its path here. Listed before a path
// with a parameter in the same place: /sessions/events is not a session.
const CORE_STREAMS: readonly LiveStream[] = [
  { path: '/sessions/events', produce: sessionListStream },
  { path: '/sessions/:id/events', produce: sessionEventsStream },
  { path: '/sessions/:id/pane/stream', produce: paneStream },
];

export function createApp({ modules = [], publicRoutes = [], installId = stateDirInstallId, pages = null, remoteControl = null, sshDevices = null, reportTokens = null }: AppOptions = {}): Express {
  const moduleStreams: LiveStream[] = modules.flatMap((module) => module.routes.flatMap((route) =>
    Object.entries(route.liveStreams ?? {}).map(([path, produce]) => ({ path: `${route.path}${path}`, produce }))));
  moduleStreamPaths = new Set([
    ...modules.flatMap((module) => module.routes.flatMap((route) => (route.streams ?? []).map((stream) => `${route.path}${stream}`))),
    ...moduleStreams.map((stream) => stream.path),
  ]);
  const liveStreams: readonly LiveStream[] = [...CORE_STREAMS, ...moduleStreams];
  // The routes read spawn/'s worktree roots (main.ts wires it first too).
  wireSpawn();
  const app = express();
  // First, before anything reads the body or answers CORS.
  app.use(requireLoopbackHostWhenLocal);
  // A message's body waits for apiRouter's login check (below).
  app.use((req, res, next) => (req.method === 'POST' && MESSAGE_SEND_PATH.test(req.path) ? next() : defaultBody(req, res, next)));
  app.use(interfaceLocale);
  app.use(compressJson);
  // Read once per app, like the rest of its configuration.
  app.use(corsFor(allowedOrigins()));
  // Who gets in at all: after CORS, so a device turned away can read why.
  if (remoteControl) app.use(remoteControlGate(remoteControl.store));

  // Every route lives under /api, owned by Express itself: whatever
  // forwards a request here (tailscale serve, the native app's SSH port
  // forward, a dev server's proxy) just passes /api/* through untouched.
  const apiRouter = Router();

  // Unprotected: a health probe needs to work before anyone's logged in,
  // and /auth/* obviously can't require the very session it's issuing. Its
  // command name tells the app which install a port is (contract/meta.ts);
  // not a secret — whoever reaches this path reaches the backend anyway.
  // It also answers the hestia command's challenge before the command sends its token (tool-token/proof.ts).
  apiRouter.get('/health', answerToolChallenge, (_req, res) => res.json({ ok: true, name: COMMAND_NAME } satisfies ApiHealth));
  // Every write in front of the login takes only JSON (http/jsonBody.ts):
  // a page the person opens can't post a form or text/plain at them.
  for (const open of ['/auth', '/identity', '/ssh-access', '/push/notices', ...publicRoutes.map((route) => route.path)]) apiRouter.use(open, requireJsonBody);
  apiRouter.use('/auth', authRouter);
  // Which install this is, proven without a login (identity/, contract/identity.ts).
  apiRouter.use('/identity', identityRouter(installId));
  // Whether a key the app signs in over SSH with can run commands here (contract/sshAccess.ts).
  apiRouter.use('/ssh-access', sshAccessRouter());
  for (const route of publicRoutes) apiRouter.use(route.path, route.router);
  // A notice read with its own key, not a login (routes/push.ts): only a
  // request carrying that key stops here; it checks the key itself.
  apiRouter.use('/push', createPushNoticeKeyRouter());

  // A request with a report token is a report or nothing (report-tokens/gate.ts).
  if (reportTokens) apiRouter.use(reportTokenGate(reportTokens.store, reportTokens.taken));

  // Everything below this line requires a valid session — this is the
  // actual gate, not the frontend's login screen (which is only a UX
  // convenience; someone hitting the API directly would sail right past
  // that). See auth/index.ts for why.
  apiRouter.use(requireAuth);
  // What the local tool token may not do, in one list (http/toolTokenLimits.ts).
  apiRouter.use(toolTokenLimits);
  apiRouter.post(MESSAGE_SEND_ROUTE, messageBody);
  apiRouter.use(rememberInterfaceLocale);
  // A request sent again on another way is done once (contract/idempotency.ts).
  apiRouter.use(idempotency());

  // Behind the login like the rest: which CLIs and version a backend runs
  // is nothing an anonymous caller needs.
  apiRouter.use('/meta', metaRouter(modules, installId, () => multiplexerMeta(), publicAddresses));
  // Every live stream on one connection (capability stream_mux).
  apiRouter.use('/streams', streamsRouter(() => liveStreams));
  apiRouter.use('/fs', fsRouter);
  apiRouter.use('/folder-access', folderAccessRouter);
  if (remoteControl) {
    apiRouter.use('/remote-control', remoteControlRouter(remoteControl.store, remoteControl.ways));
    apiRouter.use('/host-access', hostAccessRouter(remoteControl.store));
  }
  if (sshDevices) apiRouter.use('/ssh-access', deviceKeyRouter(sshDevices));
  if (reportTokens) {
    apiRouter.use('/report-tokens', reportTokensRouter(reportTokens.store, async (folder) => projectOfFolder(await listProjects(), folder)?.id ?? null));
  }
  apiRouter.use('/launch-profiles', launchProfilesRouter);
  apiRouter.use('/account-status', accountStatusRouter);
  apiRouter.use('/usage-analytics', createUsageAnalyticsRouter());
  apiRouter.use('/assist', assistRouter());
  apiRouter.use('/delegation', delegationSettingsRouter());
  apiRouter.use('/delegations', delegationsRouter());
  apiRouter.use('/forks', forksRouter());
  apiRouter.use('/permission-modes', permissionModeSettingsRouter());
  apiRouter.use('/transcript-retention', createTranscriptRetentionRouter());
  // First: its GET /sessions/events must not be taken for a session id.
  apiRouter.use('/sessions', eventsRouter);
  apiRouter.use('/sessions', sessionsRouter);
  apiRouter.use('/sessions', messagesRouter);
  apiRouter.use('/sessions', modelsRouter);
  apiRouter.use('/sessions', paneRouter);
  apiRouter.use('/sessions', terminalRouter);
  apiRouter.use('/sessions', subagentsRouter);
  apiRouter.use('/sessions', turnProcessRouter);
  apiRouter.use('/sessions', exitScreenRouter);
  apiRouter.use('/sessions', sessionDelegationRouter());
  apiRouter.use('/sessions', sessionPermissionModesRouter());
  apiRouter.use('/sessions', uploadsRouter);
  apiRouter.use('/sessions', sessionFilesRouter);
  apiRouter.use('/notes', noteUploadsRouter);
  apiRouter.use('/uploads', keptUploadsRouter);
  apiRouter.use('/push', pushRouter);
  apiRouter.use('/projects', projectsRouter);
  // The optional modules' routes, behind the login, in the order they
  // list them: after the projects' routes, before the repo routes.
  for (const module of modules) {
    for (const route of module.routes) {
      for (const [path, produce] of Object.entries(route.liveStreams ?? {})) apiRouter.get(`${route.path}${path}`, streamRoute(produce));
      apiRouter.use(route.path, route.router);
    }
  }
  apiRouter.use('/projects', repoRouter);

  app.use('/api', apiRouter);
  if (pages) app.use(pages);

  // Express's own default handler replies with a stack trace whenever
  // NODE_ENV isn't 'production' — fine for a terminal, not for a JSON API
  // response that might reach a browser. Log the real error server-side,
  // send back nothing more than "something broke" either way. Recognized
  // as error-handling middleware by Express purely from having 4 params.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    // A read in a folder the system guards (macOS's 文件, 桌面…) while its
    // question is still unanswered (host-platform/protected-folders.ts): the same
    // answer the folder picker gives, whichever route it came from.
    if (err instanceof PermissionPending) {
      if (!res.headersSent) sendError(res, 503, 'path_permission_pending', err.message, { folder: err.folder });
      return;
    }
    if (isTooLarge(err)) {
      if (!res.headersSent) sendError(res, 413, 'request_too_large', `the request is larger than ${formatBytes(err.limit)}`, { limit: formatBytes(err.limit) });
      return;
    }
    console.error(err);
    if (res.headersSent) return;
    sendError(res, 500, 'internal_error', 'internal server error');
  });

  return app;
}
