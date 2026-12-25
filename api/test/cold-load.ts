import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll } from 'vitest';
import { TEST_COLD_LOAD_LIMIT_MS } from '../../scripts/lib/heavy.mjs';

// The first import of the app transforms every route (and, with
// `modules`, every module in api/modules): on a busy host that alone runs
// past a test's hang limit (TEST_HANG_LIMIT_MS). A file that builds the app
// calls this once at its top, so the cold load happens in a beforeAll with
// the cold-load limit, and each test's own import (after vi.resetModules)
// reuses the transformed code and is timed for what the test does.
// Transforms survive vi.resetModules; the modules' state does not, so
// nothing set up here leaks into a test.
export function loadTheAppFirst(options: { modules?: boolean } = {}): void {
  beforeAll(async () => {
    await import('../src/server.js');
    if (!options.modules) return;
    const { MODULES_DIR } = await import('../src/module-host/load.js');
    for (const name of await readdir(MODULES_DIR)) {
      const entry = path.join(MODULES_DIR, name, 'index.ts');
      if (existsSync(entry)) await import(pathToFileURL(entry).href);
    }
  }, TEST_COLD_LOAD_LIMIT_MS); // slow: the first import of the app transforms every route and module
}
