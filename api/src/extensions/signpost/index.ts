import http from 'node:http';
import path from 'node:path';
import { SIGNPOST_CAPABILITY, SIGNPOST_MODULE_ID, SIGNPOST_PORT } from '../../contract/signpost.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createSignpostHandler } from './answer.js';
import { writeRegistration, type Registration } from './registrations.js';

// The machine's signpost (ADR 0137): every
// install writes where it is into a folder they share, and whichever of
// them gets the fixed port answers for all. The others look again every
// so often, so the port is taken over when the one holding it stops.
// A built-in module: main.ts adds it on one tagged line;
// HESTIA_EXTENSIONS_DISABLED=signpost leaves it out. Taking it out is this
// folder, that line, contract/signpost.ts and its test folder; the app then
// falls back to the ports it knows.

const TAKE_PORT_EVERY_MS = 30_000;

export type SignpostOptions = {
  /** The folder every install on the machine writes to; null: this one takes no part (a test's own state folder). */
  sharedDir: string | null;
  install: Registration;
  /** The address the port is taken on: this machine only, `tailscale serve` brings the tailnet in. */
  listenOn?: string;
  port?: number;
};

/**
 * The folder installs share, beside their state folders — only for one
 * whose state folder is in the usual place: a backend started on a folder
 * of its own (tests, a try-out) must not answer for the machine.
 */
export function sharedSignpostDir(stateDir: string, usualParent: string): string | null {
  return path.dirname(path.resolve(stateDir)) === path.resolve(usualParent) ? path.join(usualParent, 'hestia-installs') : null;
}

export function createSignpostModule(host: Pick<ModuleHost, 'schedule'>, options: SignpostOptions): HestiaModule & { close(): Promise<void> } {
  const { sharedDir, install, listenOn = '127.0.0.1', port = SIGNPOST_PORT } = options;
  let server: http.Server | null = null;

  function takePort(): Promise<void> {
    if (!sharedDir || server) return Promise.resolve();
    return new Promise((resolve) => {
      const next = http.createServer(createSignpostHandler(sharedDir));
      next.once('error', (error: NodeJS.ErrnoException) => {
        // Taken: another install answers for this machine, this one with it.
        if (error.code !== 'EADDRINUSE') console.error(`[signpost] signpost_listen_failed: ${listenOn}:${port}`, error);
        resolve();
      });
      next.listen(port, listenOn, () => {
        server = next;
        console.log(`hestia signpost: ${listenOn}:${port}`);
        resolve();
      });
    });
  }

  return {
    id: SIGNPOST_MODULE_ID,
    capabilities: [SIGNPOST_CAPABILITY],
    routes: [],
    start() {
      if (!sharedDir) return;
      writeRegistration(sharedDir, install).catch((error: unknown) => console.error('[signpost] signpost_register_failed', error));
      host.schedule?.every({ id: 'signpost', everyMs: TAKE_PORT_EVERY_MS, firstAfterMs: 0, run: takePort });
    },
    close: () => new Promise((resolve) => { if (server) server.close(() => resolve()); else resolve(); }),
  };
}
