// The app the backend runs under on macOS, when install.sh put one in front
// of node (api/scripts/install/macos-launcher/launcher.c): the program macOS
// keeps folder permissions against, in place of node, so a new node is not
// asked again (host-platform-caveats macos.tcc.new-node-asks-again).
//
// The launcher says where it is in HESTIA_HOST_APP. It is taken once, at
// startup, and removed from the environment: nothing the backend starts
// (tmux, the CLIs, a second backend run from a session) is under it.
//
// The launcher stays node's parent. Should it go first (killed outright,
// which launchd does only when a stop takes longer than its ExitTimeOut),
// node would be left running outside the job, holding the port the next
// start needs: noticed here, by the parent changing, and stopped the way a
// stop signal would.

import type { ScheduledPass } from '../schedule/index.js';

let adopted: string | null = null;

/** Takes HESTIA_HOST_APP out of `env` (once, at startup); the app's path, or null without one. */
export function adoptHostApp(env: NodeJS.ProcessEnv = process.env): string | null {
  const app = env.HESTIA_HOST_APP?.trim() || null;
  delete env.HESTIA_HOST_APP;
  adopted = app;
  return app;
}

/** The app adopted at startup, or null when node runs on its own. */
export function hostApp(): string | null {
  return adopted;
}

export const LAUNCHER_CHECK_MS = 2_000;

/**
 * A pass for the host's schedule (ADR 0113): calls `onGone` once when this
 * process's parent is no longer `launcher` (it ended and the process was
 * handed to launchd).
 */
export function launcherWatch(deps: { launcher: number; parent?: () => number; onGone: () => void }): ScheduledPass {
  const parent = deps.parent ?? (() => process.ppid);
  let gone = false;
  return {
    id: 'host-app.launcher',
    everyMs: LAUNCHER_CHECK_MS,
    run() {
      if (gone || parent() === deps.launcher) return;
      gone = true;
      deps.onGone();
    },
  };
}
