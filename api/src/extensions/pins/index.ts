import { PINS_CAPABILITY, PINS_MODULE_ID } from '../../contract/pins.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createPinsRouter } from './router.js';
import { createPins } from './service.js';
import { pinsPath, pinsStore } from './store.js';

// What is pinned on this host — the session list's sessions and the 檔案
// tab's files — kept here so every device sees the same (ADR 0128,
// contract/pins.ts), as a built-in module (ADR 0044, ADR 0070) with its
// routes under /api/pins, its own capability and its own file (pins.json).
// A folder moved takes the pinned files in it along (paths.onRelocate,
// ADR 0102). Taking it out (this folder, its line in main.ts) leaves the
// sessions and files as they are; the app then keeps the pins on each
// device, as before.

export function createPinsModule(host: ModuleHost): HestiaModule {
  const pins = createPins({ store: pinsStore(pinsPath(host.stateDir)), sessionExists: (id) => host.sessions.recorded(id) });
  host.paths.onRelocate?.({ id: PINS_MODULE_ID, plan: (map) => pins.relocate(map, false), apply: (map) => pins.relocate(map, true) });
  return { id: PINS_MODULE_ID, capabilities: [PINS_CAPABILITY], routes: [{ path: '/pins', router: createPinsRouter({ pins, http: host.http }) }] };
}
