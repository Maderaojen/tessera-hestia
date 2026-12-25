import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { HOST_INSTALL_CAPABILITY, HOST_INSTALL_MODULE_ID, HOST_INSTALL_UPGRADE_CAPABILITY } from '../../contract/hostInstall.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createHostInstallRouter } from './router.js';
import { createHostInstall, startDetached, type HostInstallDeps } from './service.js';

// What Hestia put on this host, and taking it off with one press in the
// app: GET /api/host-install says which
// release, where the program and the data are, the user service and the
// command, and the Node.js and tmux of its own; POST
// /api/host-install/uninstall runs this install's own
// `scripts/install.sh --uninstall` outside the backend (it stops the
// service running it); POST /api/host-install/upgrade, asked by an app
// newer than this host, checks the release's one-line installer (its
// signature with the key the first install saved) and runs it outside the
// backend too, and GET …/upgrade says how it went (§8). Only a release bundle is removable from the app: a
// source checkout is a developer's. The app's side is
// web/src/features/remote-install/ (its 這台主機 section). A built-in
// module on the module host's ports (ADR 0070); taking it out (this
// folder, its line in main.ts, contract/hostInstall.ts) leaves the backend
// as it was, and the app shows no such section.

/**
 * scripts/install.sh of the installation running this code: the first
 * folder up from here holding one (api/ in a checkout or a release
 * bundle, from src/ or dist/src/). host-maintenance has its own: each
 * module comes out on its own.
 */
export function findInstallScript(from: string = import.meta.dirname): string {
  for (let dir = from; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'scripts', 'install.sh');
    if (existsSync(candidate)) return candidate;
  }
  return 'api/scripts/install.sh';
}

function packageVersion(installScript: string): string {
  try {
    const pkg = JSON.parse(readFileSync(path.join(path.dirname(path.dirname(installScript)), 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '';
  } catch {
    return '';
  }
}

const DOWNLOAD_TIMEOUT_MS = 60_000;

async function downloadFile(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), headers: { 'user-agent': 'hestia-host-install' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export function createHostInstallModule(host: ModuleHost, options: Partial<HostInstallDeps> = {}): HestiaModule {
  const installScript = options.installScript ?? findInstallScript();
  const service = createHostInstall({
    installScript,
    stateDir: host.stateDir,
    version: packageVersion(installScript),
    // Without the login secrets (programs/child-env.ts): the installer reads its own .env.
    env: host.programs.env(),
    home: host.paths.home,
    start: startDetached,
    download: downloadFile,
    now: () => Date.now(),
    ...options,
  });
  return {
    id: HOST_INSTALL_MODULE_ID,
    capabilities: [HOST_INSTALL_CAPABILITY, HOST_INSTALL_UPGRADE_CAPABILITY],
    routes: [{ path: '/host-install', router: createHostInstallRouter(service, host.http) }],
  };
}
