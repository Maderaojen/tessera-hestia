import { DEV_SERVERS_CAPABILITY, DEV_SERVERS_MODULE_ID } from '../../contract/devServers.js';
import { sessionName } from '../../contract/sessionName.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createDevServersRouter } from './router.js';
import { createDevServers, type DevServersDeps, type SessionInfo } from './scan.js';
import { devServersPath, devServersStore } from './store.js';
import { tailscaleServe } from './tailscale-serve.js';

// 開發伺服器: which ports on the host are taken,
// by which server, started from which session — the servers a Hestia
// session or its agents started (their process descends from the
// session's tmux pane), the host's other HTTP listeners folded as 「其他」,
// and those the user took in with a name and a project; one the user
// shares to the tailnet is served by the host's Tailscale (`tailscale
// serve`, only when asked, tailscale-serve.ts). Read only when
// asked; recorded in its own file (dev-servers.json). A built-in module
// (ADR 0070): everything of the core through the module host — the
// platform's listening sockets and process table, the sessions' panes,
// the sessions and projects; and paths.onRelocate, so a folder moved or
// renamed in Hestia updates the records' folders. Taking it out (this
// folder, its line in main.ts) leaves the backend as it was; the app then
// shows no list.

export function createDevServersModule(host: ModuleHost, options: Partial<DevServersDeps> = {}): HestiaModule {
  const servers = createDevServers({
    listening: () => host.platform.listening(),
    processes: () => host.platform.processes(),
    panes: () => host.sessions.panes(),
    sessions: async () => (await host.sessions.list()).map((session): SessionInfo => ({ id: session.id, title: sessionName(session, session.projectName), projectId: session.projectId, cwd: session.cwd })),
    projects: () => host.projects.list(),
    projectOfFolder: async (folder) => (await host.projects.ofFolder?.(folder)) ?? null,
    store: devServersStore(devServersPath(host.stateDir)),
    self: host.service,
    uid: process.getuid?.() ?? null,
    aiNames: () => host.runtimes.processNames(),
    // 分享到 tailnet: the Tailscale install.sh set Hestia's own serve up on.
    tailnet: tailscaleServe({
      cli: async () => (await host.platform.software().tailscale())?.cli ?? null,
      status: () => host.platform.software().tailscaleStatus(),
      served: () => host.platform.software().tailscaleServe(),
      run: host.platform.run,
    }),
    ...options,
  });
  // A folder moved or renamed: the records' folders follow.
  host.paths.onRelocate?.({ id: DEV_SERVERS_MODULE_ID, plan: (map) => servers.relocate(map, false), apply: (map) => servers.relocate(map, true) });
  return {
    id: DEV_SERVERS_MODULE_ID,
    capabilities: [DEV_SERVERS_CAPABILITY],
    routes: [{
      path: '/dev-servers',
      router: createDevServersRouter({ servers, projectExists: (id) => host.projects.exists(id), http: host.http, requireLogin: host.auth.requireLogin }),
    }],
  };
}
