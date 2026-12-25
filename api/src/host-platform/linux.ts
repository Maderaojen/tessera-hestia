import { readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { createHostMetrics } from '@maderaojen/host-metrics';
import { parsePidPpidCommArgs, runCommand, serviceNameOrDefault, sttySettings } from './shared.js';
import { sharedReading } from '../host-load/pass-snapshot.js';
import { PROCESS_SNAPSHOT_MS, PROCESS_TABLE_KEEP_LAST_MS, PROCESS_TABLE_TIMEOUT_MS } from '../config.js';
import { linuxAway } from './away.js';
import { linuxListening } from './listening.js';
import { linuxTailscale } from './tailscale.js';
import type { CommandRunner, HostPlatform, PrivateDataPath, ProcessInspector, ProcessTable, TmuxServerLauncher } from './types.js';

/** The parts of node:fs/promises the /proc reader uses; replaced by fixtures in tests. */
export type ProcFs = {
  readFile(file: string, encoding: 'utf8'): Promise<string>;
  readdir(dir: string): Promise<string[]>;
  readlink(file: string): Promise<string>;
};

const realProcFs: ProcFs = { readFile, readdir, readlink };

/**
 * Linux: /proc for one process's open files, procps `ps` for the table,
 * and a transient systemd user scope for the tmux server.
 */
// Linux's private data: browsers'
// profiles, password managers and GNOME's keyring under ~/.config and
// ~/.local/share, and the kernel's virtual files and devices.
export function linuxPrivateData(home: string): PrivateDataPath[] {
  const config = path.join(home, '.config');
  const privateData = [
    ...['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware', '1Password', 'Bitwarden'].map((name) => path.join(config, name)),
    path.join(home, '.mozilla'),
    path.join(home, '.local', 'share', 'keyrings'),
  ];
  return [...privateData.map((entry) => ({ path: entry, kind: 'private' as const })), ...['/proc', '/sys', '/dev'].map((entry) => ({ path: entry, kind: 'system' as const }))];
}

export function createLinuxPlatform(deps: { fs?: ProcFs; run?: CommandRunner; warn?: (message: string, error: unknown) => void } = {}): HostPlatform {
  const fs = deps.fs ?? realProcFs;
  const run = deps.run ?? runCommand;
  const warn = deps.warn ?? ((message, error) => console.warn(message, error));
  return {
    id: 'linux',
    privacy: { protectedFolders: () => [], fullAccess: async () => 'not_applicable', showAccessSetting: async () => ({ shown: false, copied: false }) },
    privateData: { paths: linuxPrivateData },
    // udisks' mounts (the user's, older and newer places), then the admin's.
    places: { mountRoots: (_home, user) => [`/media/${user}`, `/run/media/${user}`, '/mnt'] },
    processes: linuxProcessTable(run),
    inspector: procInspector(fs),
    tmuxServer: systemdScopeLauncher(run, warn),
    // The journal keeps (and rotates) the service's output.
    service: { restartCommand: (name) => `systemctl --user restart ${serviceNameOrDefault(name)}.service`, logFile: () => null },
    sshd: { remoteLoginSetting: false },
    // GNU coreutils stty: the device after -F (verified coreutils 9.4, 2026-11-05).
    terminals: sttySettings(run, '-F'),
    // The same /proc and programs as the rest (fixtures in tests).
    metrics: createHostMetrics({ platform: 'linux', source: { run, readFile: (file) => fs.readFile(file, 'utf8'), readdir: (dir) => fs.readdir(dir) } }),
    software: linuxTailscale({ run }),
    listening: linuxListening(run, (file) => fs.readlink(file)),
    away: linuxAway(run),
    // Claude Code keeps its login in the config folder's file here, not in a keyring.
    keychain: { itemModifiedAt: async () => null },
  };
}

function linuxProcessTable(run: CommandRunner): ProcessTable {
  // One look for every reader within PROCESS_SNAPSHOT_MS (Q-T1063); on a busy host, the last one that worked.
  const table = sharedReading(
    async () => parsePidPpidCommArgs(await run('ps', ['-e', '-o', 'pid=,ppid=,comm=,args='], { timeoutMs: PROCESS_TABLE_TIMEOUT_MS })),
    PROCESS_SNAPSHOT_MS,
    { keepLastMs: PROCESS_TABLE_KEEP_LAST_MS },
  );
  return {
    list: () => table.get(),
    // tmux on Linux already reports argv[0]'s base name (/proc/<pid>/cmdline).
    async paneCommand(reported) {
      return reported;
    },
  };
}

function procInspector(fs: ProcFs): ProcessInspector {
  // /proc/<pid>/stat field 22 (starttime), counted after the parenthesised
  // comm, which may itself contain spaces or parentheses.
  async function readStartTime(proc: string): Promise<string | null> {
    const stat = await fs.readFile(path.join(proc, 'stat'), 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19] ?? null;
  }
  // starttime counts clock ticks since boot (USER_HZ, 100 on every Linux
  // Hestia runs on); /proc/stat's btime is the boot, in epoch seconds.
  async function startedAtMs(ticks: string): Promise<number | null> {
    const boot = /^btime (\d+)$/m.exec(await fs.readFile('/proc/stat', 'utf8').catch(() => ''))?.[1];
    return boot && /^\d+$/.test(ticks) ? Number(boot) * 1000 + Number(ticks) * 10 : null;
  }
  return {
    async inspect(pid, inspect) {
      if (!Number.isSafeInteger(pid) || pid < 2) return { status: 'unavailable' };
      const proc = `/proc/${pid}`;
      try {
        const startedAt = await readStartTime(proc);
        if (!startedAt) return { status: 'unavailable' };
        const [comm, exe, fds] = await Promise.all([
          fs.readFile(path.join(proc, 'comm'), 'utf8'),
          fs.readlink(path.join(proc, 'exe')).catch(() => null),
          fs.readdir(path.join(proc, 'fd')),
        ]);
        const targets = await Promise.all(fds.map((fd) => fs.readlink(path.join(proc, 'fd', fd)).catch(() => null)));
        const value = await inspect({
          pid,
          comm: comm.trim(),
          exe,
          openFiles: targets.filter((target): target is string => target !== null),
          startedAtMs: await startedAtMs(startedAt),
        });
        if (await readStartTime(proc).catch(() => null) !== startedAt) return { status: 'changed' };
        return { status: 'observed', value };
      } catch {
        return { status: 'unavailable' };
      }
    },
  };
}

// `systemd-run --user --scope` runs the command in a new transient scope
// of the user's systemd: same environment as here, but its own cgroup,
// which a tmux server it starts (and every pane) keeps. Removed once the
// server exits (--collect). The unit's KillMode=process (install.sh) is
// the other half: stopping the service only stops node.
const SCOPE_ARGS = ['--user', '--scope', '--quiet', '--collect'];

function systemdScopeLauncher(run: CommandRunner, warn: (message: string, error: unknown) => void): TmuxServerLauncher {
  let scopes: Promise<boolean> | null = null;
  // Whether this machine can start a user scope (systemd user instance reachable); checked once.
  const canRunScopes = () => scopes ??= run('systemd-run', [...SCOPE_ARGS, 'true'], { timeoutMs: 5_000 }).then(
    () => true,
    (err: unknown) => {
      warn('[tmux] systemd-run --user --scope is unavailable; the tmux server starts inside the API service', err);
      return false;
    },
  );
  return {
    async detached(argv, description) {
      return await canRunScopes() ? ['systemd-run', ...SCOPE_ARGS, `--description=${description}`, ...argv] : null;
    },
  };
}
