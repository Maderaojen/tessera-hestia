import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { isolateTestEnv } from '../../scripts/lib/test-env.mjs';

// The time zone, a temp HOME and git's settings of the tests' own, never
// the host's (scripts/lib/test-env.mjs): before anything below or the test
// file reads them.
const isolated = isolateTestEnv();

// config.ts resolves STATE_DIR (and the dialogue archive under it) from the
// environment when first imported, and otherwise falls back to the user's
// real state directory. Many test files import server/route modules without
// setting HESTIA_STATE_DIR themselves, so they read and wrote the live
// install's files (routes/uploads.test.ts even deleted its uploads/). Every
// test file therefore starts with a throwaway state dir; a file that needs
// its own still sets the variable, which wins over this default.
const fallbackStateDir = mkdtempSync(path.join(os.tmpdir(), 'hestia-test-state-'));

// What the shell hands down never counts: a CLI working inside a Hestia
// tmux inherits the running backend's own paths (its tmux server was
// started by the API service), and a `||=` below would then keep them —
// tests ran against the live install that way, and uploads.test.ts deleted
// its real uploads/. A file that needs its own value sets it itself.
for (const key of ['HESTIA_STATE_DIR', 'HESTIA_DIALOGUE_ROOT', 'HESTIA_SESSION_PREFIX', 'HESTIA_USER_BIN_DIR', 'HESTIA_COMMAND_NAME', 'HESTIA_TMUX_SOCKET', 'HESTIA_WORKTREES_DIR', 'HESTIA_PUBLIC_URL', 'HESTIA_JANUS_BIN']) {
  delete process.env[key];
}

// The multi-account CLI is looked up only at this override when it is set;
// without it the lookup falls back to PATH and ~/.local/bin and found this
// host's real one, so a test could list (or create) the user's accounts.
// A path that never exists: a test that needs a fake one sets its own.
const absentAccountCli = path.join(fallbackStateDir, 'no-such-bin', 'janus');

function pointAtFallback(): void {
  process.env.HESTIA_STATE_DIR ||= fallbackStateDir;
  process.env.HESTIA_JANUS_BIN ||= absentAccountCli;
}

pointAtFallback();
// Some files delete the variable in afterEach; a module re-imported after
// that (vi.resetModules) must still not resolve to the real directory.
beforeEach(pointAtFallback);

afterAll(() => {
  rmSync(fallbackStateDir, { recursive: true, force: true });
  isolated.cleanup();
});
