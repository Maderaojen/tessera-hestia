import { parsePidPpidCommArgs, runCommand } from './shared.js';
import type { CommandRunner, HostPlatform } from './types.js';

/**
 * Anything that is neither Linux nor macOS (native Windows has no tmux:
 * run the backend in WSL, which is Linux). The process table is read the
 * POSIX way and nothing is inspected, so identity observers stay pending
 * instead of guessing.
 */
export function createUnsupportedPlatform(deps: { run?: CommandRunner } = {}): HostPlatform {
  const run = deps.run ?? runCommand;
  return {
    id: 'unsupported',
    privacy: { protectedFolders: () => [], fullAccess: async () => 'not_applicable', showAccessSetting: async () => ({ shown: false, copied: false }) },
    // Nothing known: the shared list (denied-paths/index.ts) still applies, and /dev, which every Unix has.
    privateData: { paths: () => [{ path: '/dev', kind: 'system' }] },
    places: { mountRoots: () => [] },
    processes: {
      async list() {
        return parsePidPpidCommArgs(await run('ps', ['-e', '-o', 'pid=,ppid=,comm=,args=']));
      },
      async paneCommand(reported) {
        return reported;
      },
    },
    inspector: { inspect: async () => ({ status: 'unavailable' }) },
    tmuxServer: { detached: async () => null },
    service: { restartCommand: () => null, logFile: () => null },
    sshd: { remoteLoginSetting: false },
    // No known way to name another tty's device: nothing is read, nothing is masked.
    terminals: { read: async () => null },
    metrics: null,
    software: { tailscale: async () => null, tailscaleStatus: async () => null, tailscaleServe: async () => null },
    listening: null,
    away: { facts: async () => null },
    keychain: { itemModifiedAt: async () => null },
  };
}
