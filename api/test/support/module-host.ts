import { MODULE_HOST_VERSION, type ModuleHost } from '../../src/module-host/types.js';
import { projectOfFolder } from '../../src/contract/projectFolders.js';

// A ModuleHost for a module's tests (add-on or built-in): every port there,
// answering as an empty Hestia would — no sessions, no projects, no login —
// and what a test gives in `overrides` in place of a port group's entries
// (merged one level down, so `{ sessions: { get } }` keeps the other session
// ports). A port added to ModuleHost gets its default here, once, instead of
// in every test's own host.

type Overrides = { [K in keyof ModuleHost]?: ModuleHost[K] extends (...args: never[]) => unknown ? ModuleHost[K] : ModuleHost[K] extends object ? Partial<ModuleHost[K]> : ModuleHost[K] };

export function stubModuleHost(overrides: Overrides = {}): ModuleHost {
  const base: ModuleHost = {
    version: MODULE_HOST_VERSION,
    stateDir: '/nowhere',
    locale: () => 'zh-TW',
    projects: { exists: async () => false, list: async () => [], folders: async () => null },
    processors: { cli: async () => ({ unavailable: 'no_profile' }) },
    sessions: {
      list: async () => [], get: async () => null, recentTurns: async () => [], findText: async () => [], openings: async () => [],
      panes: async () => new Map(), recorded: async () => false, setAutoTitle: async () => false, onChanged: () => () => {}, identify: async () => null,
      identity: async () => null, onTurnEnded: () => () => {}, turnActivity: async () => null,
      send: async () => ({ status: 'not_running' }),
      title: async () => null, readyForInput: async () => null, delivered: async () => 'unknown', registerHold: () => () => {}, briefAddendum: async () => null, notify: async () => {},
    },
    auth: {
      isLogin: () => false,
      requireLogin: (_req, res) => { res.status(403).json({ error: 'login_required' }); },
      permissionModeAllowed: (_req, mode) => mode === undefined,
      account: () => null,
      granter: () => null,
      source: () => 'test',
      lockout: { locked: () => false, failed: () => {} },
      bearerToken: () => null,
      verifyPassword: async () => false,
    },
    pairing: {
      issue: () => 'code', status: () => ({ status: 'expired' }), cancel: () => false, revoke: () => false,
      persistRevocations: async () => {}, ttlMs: 180_000, backendUrl: () => null,
      joining: (() => { let state = { enabled: false }; return { load: async () => state, save: async (next: { enabled: boolean }) => { state = next; } }; })(),
    },
    http: { sendError: (res, status, code, message, params) => { res.status(status).json({ error: code, message, ...(params ? { params } : {}) }); } },
    sessionCli: {
      state: async () => null, limitHit: async () => null, interrupt: async () => {},
      handOff: async () => ({ ok: false, reason: 'no CLI in a stub' }), relaunch: async () => ({ ok: false, reason: 'no CLI in a stub' }),
    },
    firstMessage: {
      look: async (_id, guard) => ({ look: { do: 'wait' }, guard }), arrived: async () => ({ delivered: 'unknown', verdict: 'wait' }),
      firstTurn: () => 'watching', afterExit: async () => ({ relaunch: false, tail: null }),
    },
    streams: { open: () => () => {} },
    push: { send: async () => {} },
    platform: { metrics: () => null, software: () => ({ tailscale: async () => null, tailscaleStatus: async () => null, tailscaleServe: async () => null }), run: async () => '', mountRoots: () => [], serviceLogFile: () => null, processes: async () => [], listening: () => null },
    service: { pid: 1234, port: 4792 },
    runtimes: { processNames: () => [], accountHome: () => null, accountHomeProviders: () => [], codeLogin: () => false },
    accounts: {
      accountId: (source, provider, name) => `${source}:${provider}:${name}`, launchProfileId: (source, provider, name) => `${source}:${provider}:${name}`,
      native: () => [], list: async () => ({ accounts: [], problems: [] }), manageable: () => [],
      sourceError: (code) => new Error(code), sourceErrorOf: () => null, refreshAfterLogin: async () => {}, logins: async () => [],
      launchProfiles: async () => [],
      quota: { remaining: async () => null, refresh: async () => {}, recordLimit: async () => {}, limitedUntil: async () => null },
    },
    files: {
      deniedTier: async () => null, deniedIdentityTier: async () => null, refreshAccountHomes: async () => {}, ensureReadable: async () => {},
      guardedFolderOf: () => null, pendingFolder: () => null,
      mkdirPrivate: async () => {}, writePrivate: async () => { throw new Error('no files written in a stub'); }, scopeRoots: async () => [],
      createFolder: async () => { throw new Error('no folders made in a stub'); }, createFolderRefusalOf: () => null,
    },
    git: { listFiles: async () => null, remotes: async () => null },
    paths: { home: '/nowhere/home', uploads: '/nowhere/uploads', userBin: '/nowhere/bin', command: 'hestia' },
    load: { onPollTick: () => () => {}, pace: () => 1, setPace: () => {}, maxPace: 3, transcripts: () => ({ bytesParsed: 0, cachedBytes: 0 }) },
    tmux: { own: async () => [], sessionNames: async () => [], isShell: () => false, kill: async () => {} },
    programs: { env: () => ({}), onPath: async () => false, find: async () => null },
    tickets: {
      project: async () => null, session: async () => null, lookFacts: async () => new Map(), ofPullRequest: async () => [], seen: async () => [],
      about: async () => [], passed: async () => [], parkedWorktrees: async () => new Set(), open: async () => [], report: async () => null,
    },
  };
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const before = (base as Record<string, unknown>)[key];
    merged[key] = value && typeof value === 'object' && !Array.isArray(value) && before && typeof before === 'object' ? { ...before, ...value } : value;
  }
  const host = merged as ModuleHost;
  // A folder's project by the core's own rule (contract/projectFolders.ts) over the projects the test gave, as ports.ts does.
  if (!host.projects.ofFolder) host.projects = { ...host.projects, ofFolder: (folder) => projectsOfFolder(host.projects, folder) };
  return host;
}

/** The project `folder` belongs to, among `projects`' list and folders (the root first), by the core's rule. */
export async function projectsOfFolder(projects: Pick<ModuleHost['projects'], 'list' | 'folders'>, folder: string): Promise<string | null> {
  const all = await Promise.all((await projects.list()).map(async ({ id }) => ({
    id, ...(([root = null, ...links]) => ({ root, links: links.map((path) => ({ path })) }))((await projects.folders?.(id)) ?? []),
  })));
  return projectOfFolder(all, folder)?.id ?? null;
}
