import path from 'node:path';
import { SESSION_NAMING_CAPABILITY, SESSION_NAMING_MODULE_ID } from '../../contract/sessionNaming.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createNamer } from './namer.js';
import { createSessionNamingRouter } from './router.js';
import { namingStore } from './store.js';

// Naming sessions from their latest turns, on the AI-assist account, as an
// built-in module (ADR 0044, ADR 0070): sessions without an alias get an `autoTitle` that
// follows what they are doing, and 重新命名 can ask for names. Routes under
// /api/session-naming, capability session_naming, its own state file.
// Taking it out (this folder, its lines in main.ts and i18n/messages.ts)
// leaves the names already made as they are, no longer updated.

export function createSessionNamingModule(host: ModuleHost): HestiaModule {
  const namer = createNamer({
    sessions: host.sessions,
    processor: host.processors.cli,
    locale: host.locale,
    now: () => new Date(),
    runnerRoot: path.join(host.stateDir, 'session-naming-runner'),
    schedule: host.schedule,
  }, namingStore(path.join(host.stateDir, 'session-naming.json')));
  return {
    id: SESSION_NAMING_MODULE_ID,
    capabilities: [SESSION_NAMING_CAPABILITY],
    routes: [{ path: '/session-naming', router: createSessionNamingRouter(namer, host.http) }],
    start: () => namer.start(),
  };
}
