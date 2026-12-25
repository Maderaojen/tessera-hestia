import os from 'node:os';
import { isWithinFolded } from '@maderaojen/fs-guard';
import { HOST_FILES_CAPABILITY, HOST_FILES_DOWNLOAD_CAPABILITY, HOST_FILES_LIMITS, HOST_FILES_MKDIR_CAPABILITY, HOST_FILES_MODULE_ID } from '../../contract/hostFiles.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createHostFilesLog, type HostFilesLog } from './log.js';
import { createHostFilesReader, type HostFilesHooks, type HostFilesLimits } from './reader.js';
import { listPlaces, type PlaceStep, type PlacesFs } from './places.js';
import { requestedPath } from './paths.js';
import { createHostFilesRouter } from './router.js';
import { createProjectScope, type ProjectScope } from './scope.js';
import { createHostFilesSettingsStore } from './settings.js';
import { HOST_FILES_UNLOCK_CAPABILITY } from '../../contract/hostFileUnlock.js';
import { createUnlockGrants } from './unlock/grants.js';
import { createUnlockRouter } from './unlock/router.js';
import { createUnlockStore } from './unlock/store.js'; // host-file-unlock: the three above too

// The host's files, read-only (docs/specs/host-file-reads.md; plan
// docs/plans/desktop-file-viewer.md step 4): one folder's level, a file's
// text, an image's bytes, any file or a folder (.zip) to save (下載), and where to start (places.ts), anywhere the backend's user can read, less what
// is never read (the host's files.deniedTier, the one list the older
// endpoints use too), for the user's own login; its one write, a new empty
// folder (POST /host-files/folders, 新增資料夾), by the same rules; and, by the same rules,
// what a chat's file link outside its session's folders is (fileRefs:
// reader.probe, a stat, never an open or a guarded folder's question).
// Its host setting
// 允許查看專案以外的檔案 (settings.ts) keeps it to the projects' and
// sessions' folders when off; its counts show on the host status page
// (GET /host-files/stats). A locked file opens for a few minutes once the
// user proves it is them again (unlock/, docs/specs/host-file-unlock.md:
// a passkey, a device key or the sign-in password, checked here; its
// grants are looked at inside reader.ts's checks only; the lines tagged
// host-file-unlock). A built-in module on the module host's ports
// (ADR 0070). Taking it out (this folder, its tests, its
// text files and its tagged lines in main.ts and i18n/messages.ts) takes
// the capability, the routes and the chat links outside a session along;
// the app reads through the older
// endpoints again.

export type HostFilesOptions = {
  stateDir?: string;
  limits?: Partial<HostFilesLimits>;
  hooks?: HostFilesHooks;
  scope?: ProjectScope;
  /** macOS's guarded folders (tests: a fake ensure and folderOf); the host's files.ensureReadable and guardedFolderOf by default. */
  ensure?: (target: string) => Promise<void>;
  folderOf?: (target: string) => string | null;
  log?: HostFilesLog;
  /** Where the log's lines go (tests). */
  write?: (line: string) => void;
  now?: () => number;
  /** The starting places' home and mount roots, and their file calls (tests: a temporary home, a slow disk); this host's by default. */
  places?: { home: string; mountRoots: readonly string[]; fs?: PlacesFs };
};

function userName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? '';
  }
}

export function createHostFilesModule(host: ModuleHost, options: HostFilesOptions = {}): HestiaModule {
  const stateDir = options.stateDir ?? host.stateDir;
  const limits: HostFilesLimits = { ...HOST_FILES_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const log = options.log ?? createHostFilesLog({ stateDir, write: options.write });
  const settings = createHostFilesSettingsStore(stateDir, options.write);
  void settings.load();
  const grants = createUnlockGrants(now); // host-file-unlock
  const reader = createHostFilesReader({
    limits,
    settings: () => settings.get(),
    scope: options.scope ?? createProjectScope(() => host.files.scopeRoots()),
    ensure: options.ensure ?? ((target) => host.files.ensureReadable(target)),
    folderOf: options.folderOf ?? ((target) => host.files.guardedFolderOf(target)),
    files: host.files,
    git: host.git,
    hooks: options.hooks ?? {},
    now,
    grants, // host-file-unlock
  });
  const placesFrom = () => options.places ?? { home: host.paths.home, mountRoots: host.platform.mountRoots(host.paths.home, userName()) };
  // A chat's file link outside the session's folders (docs/specs/chat-file-links.md
  // "主機的檔案"): what reader.probe says, by this module's own rules. Not on
  // another disk (a network disk's stat may never return), and given up
  // after refTimeoutMs: either way the link stays text.
  const fileRefs = async (absolute: string) => {
    const asked = requestedPath(absolute);
    if (!asked) return null;
    if (placesFrom().mountRoots.some((root) => isWithinFolded(asked, root))) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), limits.refTimeoutMs); });
    try {
      return await Promise.race([reader.probe(asked), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const places = (step: PlaceStep) => listPlaces({ ...placesFrom(), denied: (target) => host.files.deniedTier(target), max: limits.places, step });
  // host-file-unlock
  const unlock = createUnlockRouter({ reader, store: createUnlockStore(stateDir, { now, log: options.write }), grants, now, host: { auth: host.auth, http: host.http, files: host.files } });
  return {
    id: HOST_FILES_MODULE_ID,
    capabilities: [HOST_FILES_CAPABILITY, HOST_FILES_DOWNLOAD_CAPABILITY, HOST_FILES_MKDIR_CAPABILITY, HOST_FILES_UNLOCK_CAPABILITY /* host-file-unlock */],
    routes: [{ path: '/host-files', router: createHostFilesRouter({ reader, settings, log, limits, now, places, host, unlock /* host-file-unlock */ }) }],
    // The accounts' login files join the list once their homes are known.
    start: () => { void host.files.refreshAccountHomes(); },
    fileRefs,
  };
}
