import { isBangCommand } from '../../contract/sessions.js';
import { SHELL_COMMANDS_MODULE_ID, SHELL_RUNS_CAPABILITY } from '../../contract/shellRuns.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createShellCommandsRouter, shellRunEvents } from './router.js';
import { createShellRuns, type ShellRunsDeps } from './runs.js';
import { shellRunsPath, shellRunsStore } from './store.js';

// `!` commands Hestia runs itself (docs/specs/shell-commands.md 「移除方式」),
// as a built-in module (ADR 0044, ADR 0070). Hooked in at: the core's
// offer of each send from the app (HestiaModule.takeSend), where it takes a
// `!` command for a CLI whose adapter says it runs them without recording
// them (the offer's `bangUnrecorded`; never a provider's name here); its
// routes under /api/shell-commands (the runs, and their live stream
// /events); its capability shell_runs; its own file in the state folder.
// Taking it out (this folder, its line in main.ts) leaves `!` commands
// typed into the CLI as before; the app then sends nothing takeable.

export function createShellCommandsModule(host: ModuleHost, options: Omit<ShellRunsDeps, 'store'> = {}): HestiaModule {
  const runs = createShellRuns({ ...options, store: shellRunsStore(shellRunsPath(host.stateDir)) });
  const sessionExists = (id: string) => host.sessions.recorded(id);
  return {
    id: SHELL_COMMANDS_MODULE_ID,
    capabilities: [SHELL_RUNS_CAPABILITY],
    routes: [{
      path: '/shell-commands',
      router: createShellCommandsRouter({ runs, sessionExists, http: host.http }),
      liveStreams: { '/events': shellRunEvents({ runs, sessionExists }) },
    }],
    start() {
      runs.recover(sessionExists).catch((err: unknown) => console.error('[shell-commands] could not look over the runs a restart cut off', err));
    },
    async takeSend(send) {
      if (!isBangCommand(send.text) || !send.bangUnrecorded) return null;
      const run = await runs.start(send.sessionId, send.conversationId, send.text.slice(1).trim(), send.environment);
      return { id: run.id };
    },
  };
}
