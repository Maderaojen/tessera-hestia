import path from 'node:path';
import { childEnv } from '../programs/child-env.js';
import { runProgram } from '../programs/run-program.js';
import type { CommandRunner, ProcessEntry, TerminalSettings } from './types.js';

export const PS_TIMEOUT_MS = 2_000;

// The service install.sh runs the API as (--service-name, written to .env as
// HESTIA_SERVICE_NAME without the platform's prefix or suffix), so what the
// CLI tells the user to restart is this install's, not production's.
export const DEFAULT_SERVICE_NAME = 'hestia-api';
const SERVICE_NAME_RE = /^[A-Za-z0-9_.@-]+$/;

/** A service name install.sh would take, else the default one. */
export function serviceNameOrDefault(name: string | undefined): string {
  return name && SERVICE_NAME_RE.test(name) ? name : DEFAULT_SERVICE_NAME;
}

/**
 * This install's service, from its .env. An install from before
 * HESTIA_SERVICE_NAME was written has none: the dev installs
 * scripts/split-dev.sh and scripts/bootstrap-host.sh made then always paired
 * --command-name hestia-dev with --service-name hestia-dev-api, so that
 * command name stands for that service (install.sh service_unit_name reads
 * it the same way). Anything else is the default.
 */
export function installedServiceName(env: Readonly<Record<string, string | undefined>>): string {
  const name = env.HESTIA_SERVICE_NAME?.trim();
  if (name) return serviceNameOrDefault(name);
  return env.HESTIA_COMMAND_NAME?.trim() === 'hestia-dev' ? 'hestia-dev-api' : DEFAULT_SERVICE_NAME;
}

/**
 * The system's own tool folders, added to a PATH that lacks them: lsof
 * lives in /usr/sbin on macOS, and a service or CI runner started with a
 * short PATH (2026-12-08: a self-hosted CI runner had
 * …:/usr/bin:/bin) otherwise can't find it, so every inspection came back
 * unavailable. Appended, so anything the PATH already prefers wins.
 */
const SYSTEM_TOOL_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

export function withSystemToolDirs(pathValue: string | undefined): string {
  const dirs = (pathValue ?? '').split(':').filter(Boolean);
  return [...dirs, ...SYSTEM_TOOL_DIRS.filter((dir) => !dirs.includes(dir))].join(':');
}

/** The real CommandRunner: no shell, the API's secrets left out of the child's environment, the system's tools on its PATH. */
export const runCommand: CommandRunner = async (file, args, options = {}) => {
  const env = { ...childEnv(), ...options.env };
  // By its full path, found once (run-program.ts): ps runs every poll.
  const { stdout } = await runProgram(file, args, {
    env: { ...env, PATH: withSystemToolDirs(env.PATH) },
    timeoutMs: options.timeoutMs ?? PS_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
};

/**
 * `ps -o pid=,ppid=,comm=,args=` as procps (Linux) prints it: comm is the
 * kernel's short name and never holds a space.
 */
export function parsePidPpidCommArgs(table: string): ProcessEntry[] {
  return table.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), comm: match[3]!, args: match[4]! }] : [];
  });
}

/**
 * A command name as tmux's #{pane_current_command} gives it: argv[0]'s
 * base name, without the `-` a login shell's argv[0] starts with.
 */
export function commandName(argv0: string): string {
  return path.basename(argv0.trim().replace(/^-/, ''));
}

// stty answers at once; a tty that vanished between list-panes and here just fails.
const STTY_TIMEOUT_MS = 2_000;

/**
 * `stty <deviceFlag> <tty> -a`: BSD stty names the device with `-f`, GNU
 * coreutils' with `-F`. Only a /dev path is passed on. Never throws.
 */
export function sttySettings(run: CommandRunner, deviceFlag: '-f' | '-F'): TerminalSettings {
  return {
    async read(tty) {
      if (!/^\/dev\/[\w./-]+$/.test(tty) || tty.includes('..')) return null;
      return run('stty', [deviceFlag, tty, '-a'], { env: { LC_ALL: 'C' }, timeoutMs: STTY_TIMEOUT_MS }).catch(() => null);
    },
  };
}
