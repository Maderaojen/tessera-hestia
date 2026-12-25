import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHostMetrics, DARWIN_PS_ARGS } from '@maderaojen/host-metrics';
import { childEnv } from '../programs/child-env.js';
import { sharedReading } from '../host-load/pass-snapshot.js';
import { PANE_COMMAND_KEEP_MS, PROCESS_SNAPSHOT_MS, PROCESS_TABLE_KEEP_LAST_MS, PROCESS_TABLE_TIMEOUT_MS, THERMAL_PRESSURE_KEEP_MS } from '../config.js';
import { commandName, runCommand, serviceNameOrDefault, sttySettings } from './shared.js';
import { darwinAway } from './away.js';
import { darwinListening } from './listening.js';
import { darwinTailscale } from './tailscale.js';
import type { CommandRunner, FolderAccessStatus, HostKeychain, FolderPrivacy, HostPlatform, PrivateDataPath, ProcessEntry, ProcessInspector, ProcessTable, TmuxServerLauncher } from './types.js';

// macOS has no /proc and a BSD ps whose options differ from procps':
//   - `-e` means "show the environment", not "every process": `-A` is.
//   - `comm` is argv[0] (a full path when the program was started by its
//     path), and, unless it is the last column, cut to 16 characters.
//   - tmux reports #{pane_current_command} from the kernel's p_comm, the
//     executable file's name, not argv[0]: Claude Code's executable is
//     its version (…/claude/versions/2.1.304), so tmux says `2.1.304`.
// Verified on macOS 26.7 (Apple Silicon), tmux 3.8, 2026-10-20.
const LSOF_TIMEOUT_MS = 5_000;
// install.sh's LaunchAgent labels (scripts/install/platform-darwin.sh LAUNCHD_LABEL_PREFIX).
const LAUNCHD_LABEL_PREFIX = 'me.maderaojen.';
// lstart in the C locale: "Tue Oct 20 15:45:43 2026" (other locales
// translate it, e.g. "二 10月/20 …").
const C_LOCALE = { LC_ALL: 'C' };
const LSTART_AND_COMM = /^\s*(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.*)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A C-locale lstart ("Tue Oct 20 15:45:43 2026", local time) as epoch ms; null when it isn't one. */
export function lstartMs(lstart: string): number | null {
  const match = /^\S+ (\S+) (\d+) (\d\d):(\d\d):(\d\d) (\d{4})$/.exec(lstart);
  const month = match ? MONTHS.indexOf(match[1]!) : -1;
  if (!match || month < 0) return null;
  return new Date(Number(match[6]), month, Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5])).getTime();
}

/**
 * macOS: BSD `ps` for the process table and start times, `lsof` for one
 * process's open files. The tmux server needs nothing special: tmux puts
 * itself in a session of its own, and the launchd job that runs the API
 * (install.sh's LaunchAgent) sets AbandonProcessGroup, so stopping the
 * job never signals it.
 */
export function createDarwinPlatform(deps: { run?: CommandRunner } = {}): HostPlatform {
  const run = deps.run ?? runCommand;
  const table = darwinProcessSnapshot(run);
  return {
    id: 'darwin',
    privacy: darwinPrivacy({ run }),
    privateData: { paths: darwinPrivateData },
    // Every mounted disk, the startup one too (a symlink to /, left out where listed).
    places: { mountRoots: () => ['/Volumes'] },
    processes: darwinProcessTable(table),
    inspector: lsofInspector(run),
    tmuxServer: noDetachNeeded,
    // install.sh's LaunchAgent: me.maderaojen.<service name>, in the GUI domain.
    service: {
      restartCommand: (name) => `launchctl kickstart -k gui/${process.getuid?.() ?? '$(id -u)'}/${LAUNCHD_LABEL_PREFIX}${serviceNameOrDefault(name)}`,
      // install.sh's SERVICE_LOG (api/scripts/install/platform-darwin.sh): launchd only appends to it.
      logFile: (name) => path.join(os.homedir(), 'Library', 'Logs', 'Hestia', `${serviceNameOrDefault(name)}.log`),
    },
    // sshd is off until System Settings › Sharing › Remote Login is on.
    sshd: { remoteLoginSetting: true },
    // BSD stty: the device after -f (verified macOS 26.7, 2026-11-05).
    terminals: sttySettings(run, '-f'),
    // Its process list from the same ps as everyone's (darwinProcessSnapshot);
    // the thermal level kept a while (Q-T1284), for the page and the alerts alike.
    metrics: createHostMetrics({ platform: 'darwin', source: { run: table.answering(run) }, thermalPressureMaxAgeMs: THERMAL_PRESSURE_KEEP_MS }),
    software: darwinTailscale({ run }),
    listening: darwinListening(run),
    away: darwinAway(run),
    keychain: darwinKeychain(run),
  };
}

// The Keychain, attributes only: `security find-generic-password -s <service>`
// without -w or -g prints the item's attributes and never its secret, and
// asks nothing on the screen (macOS 26.7, 2026-11-19); a missing item exits 44.
// mdat is when the item last changed, in UTC: "20261119101820Z\000".
const KEYCHAIN_TIMEOUT_MS = 3_000;
const KEYCHAIN_MDAT = /^\s*"mdat"<timedate>=\S+\s+"(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z/m;

/** An item's mdat, out of `security find-generic-password`'s attributes, as epoch ms; null when it isn't there. */
export function parseKeychainModifiedAt(attributes: string): number | null {
  const match = KEYCHAIN_MDAT.exec(attributes);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  return Number.isFinite(ms) ? ms : null;
}

function darwinKeychain(run: CommandRunner): HostKeychain {
  return {
    async itemModifiedAt(service) {
      try {
        return parseKeychainModifiedAt(await run('security', ['find-generic-password', '-s', service], { timeoutMs: KEYCHAIN_TIMEOUT_MS }));
      } catch {
        return null;
      }
    },
  };
}

// macOS's private data: browsers'
// profiles and cookies, password managers, the keychains, Messages and
// Mail — under ~/Library — and /dev.
export function darwinPrivateData(home: string): PrivateDataPath[] {
  const support = path.join(home, 'Library', 'Application Support');
  const privateData = [
    ...['Google/Chrome', 'Chromium', 'Microsoft Edge', 'BraveSoftware', 'Arc', 'Firefox', '1Password', 'Bitwarden'].map((name) => path.join(support, name)),
    path.join(home, 'Library', 'Safari'),
    path.join(home, 'Library', 'Cookies'),
    path.join(home, 'Library', 'Group Containers', '2BUA8C4S2C.com.1password'),
    path.join(home, 'Library', 'Keychains'),
    '/Library/Keychains',
    path.join(home, 'Library', 'Messages'),
    path.join(home, 'Library', 'Mail'),
  ];
  return [...privateData.map((entry) => ({ path: entry, kind: 'private' as const })), { path: '/dev', kind: 'system' }];
}

// What macOS's privacy controls (TCC) ask about: the user's Desktop,
// Documents, Downloads, media and Library folders (Library holds iCloud
// Drive, Mail, Messages…), the Trash, and removable and network volumes.
// Asking about a whole folder errs on the side of skipping it: nobody keeps
// a project in ~/Library or ~/Music.
//
// Full Disk Access is read from the privacy database itself: only a
// program with it may open ~/Library/Application Support/com.apple.TCC/
// TCC.db, and trying never makes the system ask (macOS 26.7, 2026-10-29).
// The setting's page opens on the Mac's screen from the LaunchAgent (it
// runs in the user's GUI domain): System Settings › Privacy & Security ›
// Full Disk Access, and Finder with the program picked; its path goes on
// the Mac's clipboard (pbcopy), for the list's + → ⌘⇧G → ⌘V: the person
// at the Mac has nothing to type or drag, wherever the request came from.
export const FULL_DISK_ACCESS_SETTING = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
const ACCESS_PROBE_TIMEOUT_MS = 3_000;

export function darwinPrivacy(deps: { run: CommandRunner; openForRead?: (file: string) => Promise<void>; copy?: (text: string) => Promise<void> }): FolderPrivacy {
  const openForRead = deps.openForRead ?? (async (file: string) => { await (await open(file, 'r')).close(); });
  const copy = deps.copy ?? pbcopy;
  return {
    protectedFolders: (home) => [
      ...['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures', '.Trash'].map((name) => path.join(home, name)),
      '/Volumes',
    ],
    async fullAccess(home) {
      const probe = openForRead(path.join(home, 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db')).then(
        (): FolderAccessStatus => 'granted',
        (err: NodeJS.ErrnoException): FolderAccessStatus => (err.code === 'EPERM' || err.code === 'EACCES' ? 'not_granted' : 'unknown'),
      );
      const late = new Promise<FolderAccessStatus>((resolve) => { setTimeout(() => resolve('unknown'), ACCESS_PROBE_TIMEOUT_MS).unref(); });
      return Promise.race([probe, late]);
    },
    async showAccessSetting(executable) {
      const copied = await copy(executable).then(() => true, () => false);
      try {
        await deps.run('open', [FULL_DISK_ACCESS_SETTING]);
        await deps.run('open', ['-R', executable]);
        return { shown: true, copied };
      } catch {
        return { shown: false, copied };
      }
    },
  };
}

function pbcopy(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'], env: childEnv() });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pbcopy exited ${code}`))));
    child.stdin.end(text);
  });
}

const noDetachNeeded: TmuxServerLauncher = { detached: async () => null };

// Every column a reader of the process table needs, in one ps, comm last
// (so whole): the table with arguments (pid, ppid, comm), the panes'
// foreground processes (tpgid), the host's load (uid, rss, time).
const PROCESS_COLUMNS = ['-A', '-o', 'pid=,ppid=,uid=,rss=,time=,tpgid=,comm='] as const;
const PROCESS_ARGS = ['-A', '-ww', '-o', 'pid=,args='] as const;

/** One row of `ps -A -o pid=,ppid=,uid=,rss=,time=,tpgid=,comm=`: rss and time as ps printed them. */
export type DarwinProcessRow = { pid: number; ppid: number; uid: number; rss: string; time: string; tpgid: number; comm: string };

/** `ps -A -o pid=,ppid=,uid=,rss=,time=,tpgid=,comm=` (PROCESS_COLUMNS); a line it can't read is skipped. */
export function parseDarwinProcessColumns(output: string): DarwinProcessRow[] {
  return output.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(-?\d+)\s+(\S.*)$/.exec(line);
    if (!match) return [];
    return [{ pid: Number(match[1]), ppid: Number(match[2]), uid: Number(match[3]), rss: match[4]!, time: match[5]!, tpgid: Number(match[6]), comm: match[7]!.trim() }];
  });
}

/** The process table's rows joined with `ps -A -ww -o pid=,args=`, as Linux-style rows: comm a bare name. */
export function parseDarwinProcessTable(rows: readonly DarwinProcessRow[], pidArgs: string): ProcessEntry[] {
  const args = new Map<number, string>();
  for (const line of pidArgs.split('\n')) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (match) args.set(Number(match[1]), match[2]!.trim());
  }
  return rows.map((row) => ({ pid: row.pid, ppid: row.ppid, comm: commandName(row.comm), args: args.get(row.pid) ?? '' }));
}

type DarwinProcessSnapshot = {
  rows(): Promise<DarwinProcessRow[]>;
  withArgs(): Promise<ProcessEntry[]>;
  /** `run`, with host-metrics' own ps (DARWIN_PS_ARGS) answered from the shared rows. */
  answering(run: CommandRunner): CommandRunner;
};

// One look at the process table for every reader within PROCESS_SNAPSHOT_MS
// (Q-T1063): the poll pass, the host status and the terminal views each
// listed it with a ps of their own columns.
function darwinProcessSnapshot(run: CommandRunner): DarwinProcessSnapshot {
  const reading = { timeoutMs: PROCESS_TABLE_TIMEOUT_MS };
  const kept = { keepLastMs: PROCESS_TABLE_KEEP_LAST_MS };
  const rows = sharedReading(async () => parseDarwinProcessColumns(await run('ps', PROCESS_COLUMNS, reading)), PROCESS_SNAPSHOT_MS, kept);
  const args = sharedReading(() => run('ps', PROCESS_ARGS, reading), PROCESS_SNAPSHOT_MS, kept);
  const metricsPs = DARWIN_PS_ARGS.join(' ');
  return {
    rows: () => rows.get(),
    async withArgs() {
      const [table, pidArgs] = await Promise.all([rows.get(), args.get()]);
      return parseDarwinProcessTable(table, pidArgs);
    },
    answering: (inner) => async (file, argv, options) => {
      if (file !== 'ps' || argv.join(' ') !== metricsPs) return inner(file, argv, options);
      // As DARWIN_PS_ARGS prints it: pid, uid, ppid, rss, time, comm.
      return (await rows.get()).map((row) => `${row.pid} ${row.uid} ${row.ppid} ${row.rss} ${row.time} ${row.comm}`).join('\n');
    },
  };
}

function darwinProcessTable(table: DarwinProcessSnapshot): ProcessTable {
  // Each pane's name, kept while tmux names its command the same
  // (PANE_COMMAND_KEEP_MS; Q-T1268): one per pane pid.
  const named = new Map<number, { reported: string; name: string; at: number }>();
  return {
    list: () => table.withArgs(),
    // What tmux on Linux reports: argv[0] of the pane's foreground process
    // group leader (the group tcgetpgrp names, as tmux asks for it), from
    // the shared process table.
    async paneCommand(reported, panePid) {
      if (panePid === null || !Number.isSafeInteger(panePid) || panePid < 1) return reported;
      const now = performance.now();
      const kept = named.get(panePid);
      if (kept && kept.reported === reported && now - kept.at <= PANE_COMMAND_KEEP_MS) return kept.name;
      const rows = await table.rows().catch(() => null);
      const byPid = new Map(rows?.map((row) => [row.pid, row]));
      const leader = byPid.get(panePid)?.tpgid;
      if (leader === undefined || leader < 1) return reported;
      const name = commandName(byPid.get(leader)?.comm ?? '');
      if (!name) return reported;
      for (const [pid, one] of named) if (now - one.at > PANE_COMMAND_KEEP_MS) named.delete(pid);
      named.set(panePid, { reported, name, at: now });
      return name;
    },
  };
}

/** `lsof -F fn` output: the executable (the first `txt` entry) and every numbered descriptor's name. */
export function parseLsofFields(output: string): { exe: string | null; openFiles: string[] } {
  let fd = '';
  let exe: string | null = null;
  const openFiles: string[] = [];
  for (const line of output.split('\n')) {
    const field = line[0];
    const value = line.slice(1);
    if (field === 'f') fd = value;
    else if (field === 'n') {
      if (fd === 'txt') exe ??= value;
      else if (/^\d+$/.test(fd)) openFiles.push(value);
    } else if (field === 'p') fd = '';
  }
  return { exe, openFiles };
}

function lsofInspector(run: CommandRunner): ProcessInspector {
  // Start time (to the second) and argv[0]; the start time is the fence,
  // argv[0] tightens it (a reused PID would also have to start in the same
  // second under the same name).
  async function identity(pid: number): Promise<{ startedAt: string; comm: string } | null> {
    const line = (await run('ps', ['-o', 'lstart=,comm=', '-p', String(pid)], { env: C_LOCALE })).split('\n')[0] ?? '';
    const match = LSTART_AND_COMM.exec(line);
    return match ? { startedAt: match[1]!.replace(/\s+/g, ' '), comm: commandName(match[2]!) } : null;
  }
  return {
    async inspect(pid, inspect) {
      if (!Number.isSafeInteger(pid) || pid < 2) return { status: 'unavailable' };
      try {
        const before = await identity(pid);
        if (!before) return { status: 'unavailable' };
        // -n -P: no name lookups; -w: no warnings. Exits non-zero when the
        // process is gone (or nothing could be listed): unavailable.
        const files = parseLsofFields(await run('lsof', ['-n', '-P', '-w', '-p', String(pid), '-F', 'fn'], { timeoutMs: LSOF_TIMEOUT_MS }));
        const value = await inspect({ pid, comm: before.comm, exe: files.exe, openFiles: files.openFiles, startedAtMs: lstartMs(before.startedAt) });
        const after = await identity(pid).catch(() => null);
        if (!after || after.startedAt !== before.startedAt || after.comm !== before.comm) return { status: 'changed' };
        return { status: 'observed', value };
      } catch {
        return { status: 'unavailable' };
      }
    },
  };
}
