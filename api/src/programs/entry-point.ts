import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Whether a file was started as the program (`node <file>`), not imported.
// For the entry points Claude Code and other CLIs run by path (hooks, the
// status line). Compares real paths: on a host deployed by rollout they are
// run through the `current -> releases/<sha>` symlink, and Node gives
// import.meta.url as the real path but leaves argv[1] as typed (Q-T1556).
// An add-on module can't import it at run time (eslint/module-boundaries.js):
// the ledger's hook does the same check.

/** True when `importMetaUrl` (pass `import.meta.url`) is the file `node` was started with. */
export function isMainModule(importMetaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
}
