import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A test's own tmux server (`tmux -L <name>`), ended with nothing left of it.
// tmux leaves a server's socket file in its folder after `kill-server`
// (tmux 3.8 on macOS, 2026-12-14): every run of the tmux tests added a few
// to /tmp/tmux-<uid>, 70 of them on quasar by then (Q-T1067).

/** Whether this host has tmux at all: the tests on a real tmux are skipped without it. */
export const hasTmux = (() => {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** Where tmux puts the socket of `tmux -L <name>`: $TMUX_TMPDIR, else /tmp, then tmux-<uid> (tmux(1), -L). */
export function tmuxSocketPath(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.TMUX_TMPDIR?.trim() || '/tmp', `tmux-${os.userInfo().uid}`, name);
}

/** Ends the server `name` (if it runs) and removes its socket file. */
export function endTmuxServer(name: string): void {
  try {
    // A busy host can take a while; the server must not outlive the test.
    execFileSync('tmux', ['-L', name, 'kill-server'], { stdio: 'ignore', timeout: 10_000 });
  } catch {
    // Not running (never started, or already gone).
  }
  rmSync(tmuxSocketPath(name), { force: true });
}
