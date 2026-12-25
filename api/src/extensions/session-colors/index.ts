import { SESSION_COLORS_CAPABILITY, SESSION_COLORS_MODULE_ID } from '../../contract/sessionColors.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createSessionColorsRouter } from './router.js';
import { sessionColorsPath, sessionColorsStore } from './store.js';

// A colour per session (docs/specs/session-colors.md 「移除方式」), as a
// built-in module (ADR 0044, ADR 0070) with its routes under
// /api/session-colors, its own capability and its own file. Taking it out
// (this folder, its line in main.ts) leaves the sessions as they are; the
// app then offers no colours.

export function createSessionColorsModule(host: ModuleHost): HestiaModule {
  const router = createSessionColorsRouter({
    store: sessionColorsStore(sessionColorsPath(host.stateDir)),
    sessionExists: (id) => host.sessions.recorded(id),
    http: host.http,
  });
  return { id: SESSION_COLORS_MODULE_ID, capabilities: [SESSION_COLORS_CAPABILITY], routes: [{ path: '/session-colors', router }] };
}
