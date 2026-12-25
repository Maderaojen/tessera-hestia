import { HOST_MAINTENANCE_CAPABILITY, HOST_MAINTENANCE_MODULE_ID } from '../../contract/hostMaintenance.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { findInstallScript } from './paths.js';
import { pushSecurityUpdate } from './push.js';
import { createHostMaintenanceRouter } from './router.js';
import { createHostMaintenance, type HostMaintenanceDeps } from './service.js';
import { hostMaintenancePath, hostMaintenanceStore } from './store.js';

// Software on the host that Hestia relies on but isn't part of it — for
// now Tailscale: which version runs, what
// is out, and who updates it how. Asks Tailscale's two public files once a
// day, serves GET /api/host-maintenance and POST /api/host-maintenance/check,
// and pushes a security update this host lacks once. A built-in module on
// the module host's ports (ADR 0070). Taking it out (this folder, its line
// in main.ts) leaves the backend as it was.

const FETCH_TIMEOUT_MS = 15_000;
/** After starting, before the first look (the backend has more urgent things then). */
const FIRST_CHECK_MS = 30_000;
/** How often it looks whether a check is due. */
const DUE_CHECK_MS = 60 * 60 * 1000;

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { 'user-agent': 'hestia-host-maintenance' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

export function createHostMaintenanceModule(host: ModuleHost, options: Partial<HostMaintenanceDeps> = {}): HestiaModule {
  const service = createHostMaintenance({
    now: () => Date.now(),
    fetchText,
    software: host.platform.software(),
    store: hostMaintenanceStore(hostMaintenancePath(host.stateDir)),
    installScript: findInstallScript(),
    notify: (check) => pushSecurityUpdate(host.push, check),
    ...options,
  });
  return {
    id: HOST_MAINTENANCE_MODULE_ID,
    capabilities: [HOST_MAINTENANCE_CAPABILITY],
    routes: [{ path: '/host-maintenance', router: createHostMaintenanceRouter(service) }],
    start() {
      host.schedule?.every({ id: 'host-maintenance.check', everyMs: DUE_CHECK_MS, firstAfterMs: FIRST_CHECK_MS, run: () => service.check() });
    },
  };
}
