import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDarwinPlatform, createHostPlatform, createLinuxPlatform, createUnsupportedPlatform, installedServiceName, useHostPlatform } from '../src/host-platform/index.js';
import { lstartMs, parseDarwinProcessColumns, parseDarwinProcessTable, parseLsofFields } from '../src/host-platform/darwin.js';
import { PANE_COMMAND_KEEP_MS, PROCESS_SNAPSHOT_MS, THERMAL_PRESSURE_KEEP_MS } from '../src/config.js';
import { withPassSnapshot } from '../src/host-load/pass-snapshot.js';
import type { ProcFs } from '../src/host-platform/linux.js';
import type { CommandRunner } from '../src/host-platform/types.js';
import { observeCodexSession } from '../src/runtimes/codex-cli.js';
import { inspectProcess, openFilesIn } from '../src/runtimes/process-evidence.js';
import { getPaneCurrentCommand } from '../src/multiplexer/tmux/panes.js';
import { useSessionSockets } from '../src/multiplexer/tmux/run.js';
import { endTmuxServer, hasTmux } from './support/tmux-server.js';

// Each platform's implementation, fed fixtures (so these run on any OS),
// then the one for this machine against real processes.

/** A CommandRunner answering from a script: `file args…` → stdout, or an Error to reject with. */
function scripted(answers: Record<string, string | Error | (() => string | Error)>): CommandRunner & { calls: string[] } {
  const calls: string[] = [];
  const run = (async (file, args) => {
    const key = [file, ...args].join(' ');
    calls.push(key);
    const answer = answers[key];
    const value = typeof answer === 'function' ? answer() : answer;
    if (value === undefined) throw new Error(`unexpected command: ${key}`);
    if (value instanceof Error) throw value;
    return value;
  }) as CommandRunner & { calls: string[] };
  run.calls = calls;
  return run;
}

describe('picking the platform', () => {
  it('has Linux and macOS implementations, and one that observes nothing for the rest', () => {
    expect(createHostPlatform('linux').id).toBe('linux');
    expect(createHostPlatform('darwin').id).toBe('darwin');
    // Native Windows has no tmux (WSL reports linux); nor is anything else supported.
    expect(createHostPlatform('win32').id).toBe('unsupported');
    expect(createHostPlatform('freebsd').id).toBe('unsupported');
  });

  it('an unsupported platform never claims to have seen a process', async () => {
    const inspect = vi.fn();
    expect(await createUnsupportedPlatform().inspector.inspect(1234, inspect)).toEqual({ status: 'unavailable' });
    expect(inspect).not.toHaveBeenCalled();
    expect(await createUnsupportedPlatform().tmuxServer.detached(['tmux'], 'x')).toBeNull();
  });

  it("names each platform's own way to restart the installed service", () => {
    expect(createLinuxPlatform().service.restartCommand()).toBe('systemctl --user restart hestia-api.service');
    expect(createDarwinPlatform().service.restartCommand()).toMatch(/^launchctl kickstart -k gui\/\S+\/me\.maderaojen\.hestia-api$/);
    expect(createUnsupportedPlatform().service.restartCommand()).toBeNull();
    // The log the backend keeps from growing: launchd's file; systemd's journal keeps its own.
    expect(createDarwinPlatform().service.logFile('hestia-dev-api')).toMatch(/\/Library\/Logs\/Hestia\/hestia-dev-api\.log$/);
    expect(createLinuxPlatform().service.logFile()).toBeNull();
    expect(createUnsupportedPlatform().service.logFile()).toBeNull();
  });

  it("names where each platform mounts other disks (the host files' starting places)", () => {
    expect(createDarwinPlatform().places.mountRoots('/Users/me', 'me')).toEqual(['/Volumes']);
    expect(createLinuxPlatform().places.mountRoots('/home/me', 'me')).toEqual(['/media/me', '/run/media/me', '/mnt']);
    expect(createUnsupportedPlatform().places.mountRoots('/home/me', 'me')).toEqual([]);
  });

  it('restarts the service this install was given, never production\'s by default', () => {
    expect(createLinuxPlatform().service.restartCommand('hestia-dev-api')).toBe('systemctl --user restart hestia-dev-api.service');
    expect(createDarwinPlatform().service.restartCommand('hestia-dev-api')).toMatch(/^launchctl kickstart -k gui\/\S+\/me\.maderaojen\.hestia-dev-api$/);
    // A name install.sh would refuse is not passed on to a shell.
    expect(createLinuxPlatform().service.restartCommand('a b; rm -rf x')).toBe('systemctl --user restart hestia-api.service');
  });

  it("reads this install's service name from its .env", () => {
    expect(installedServiceName({})).toBe('hestia-api');
    expect(installedServiceName({ HESTIA_SERVICE_NAME: 'hestia-dev-api' })).toBe('hestia-dev-api');
    expect(installedServiceName({ HESTIA_SERVICE_NAME: ' second ' })).toBe('second');
    // Dev installs from before the name was written: their command name.
    expect(installedServiceName({ HESTIA_COMMAND_NAME: 'hestia-dev' })).toBe('hestia-dev-api');
    expect(installedServiceName({ HESTIA_COMMAND_NAME: 'hestia-dev', HESTIA_SERVICE_NAME: 'other' })).toBe('other');
    expect(installedServiceName({ HESTIA_COMMAND_NAME: 'hestia' })).toBe('hestia-api');
    expect(installedServiceName({ HESTIA_SERVICE_NAME: 'bad name' })).toBe('hestia-api');
  });
});

describe('Linux: /proc and procps', () => {
  // /proc/<pid>/stat: field 22 is the start time; comm may hold spaces and ')'.
  const stat = (start: number) => `4242 (co dex)) S 1 4242 4242 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 ${start} 1000 100`;
  function procFs(files: Record<string, string | (() => string)>, links: Record<string, string>, dirs: Record<string, string[]>): ProcFs {
    const missing = (file: string) => Object.assign(new Error(`ENOENT ${file}`), { code: 'ENOENT' });
    return {
      readFile: async (file) => {
        const content = files[file];
        if (content === undefined) throw missing(file);
        return typeof content === 'function' ? content() : content;
      },
      readlink: async (file) => { if (!(file in links)) throw missing(file); return links[file]!; },
      readdir: async (dir) => { if (!(dir in dirs)) throw missing(dir); return dirs[dir]!; },
    };
  }
  const links = {
    '/proc/4242/exe': '/opt/codex/codex',
    '/proc/4242/fd/0': '/dev/pts/3',
    '/proc/4242/fd/7': '/home/u/.codex/thread-writer-locks/x.lock',
    '/proc/4242/fd/9': 'socket:[123]',
  };
  const dirs = { '/proc/4242/fd': ['0', '7', '8', '9'] }; // 8 closed while looking

  it('reads comm, the executable and every open descriptor, fenced by the start time', async () => {
    const fs = procFs({ '/proc/4242/stat': stat(777), '/proc/4242/comm': 'codex\n', '/proc/stat': 'cpu  1 2 3\nbtime 1794700000\nprocesses 9\n' }, links, dirs);
    const inspection = await createLinuxPlatform({ fs }).inspector.inspect(4242, (view) => view);
    expect(inspection).toEqual({ status: 'observed', value: {
      pid: 4242, comm: 'codex', exe: '/opt/codex/codex',
      openFiles: ['/dev/pts/3', '/home/u/.codex/thread-writer-locks/x.lock', 'socket:[123]'],
      // boot + 777 ticks of 10 ms
      startedAtMs: 1794700000_000 + 7_770,
    } });
    // No /proc/stat to read the boot from: the start can't be told, the rest still can.
    const noBoot = procFs({ '/proc/4242/stat': stat(777), '/proc/4242/comm': 'codex\n' }, links, dirs);
    expect(await createLinuxPlatform({ fs: noBoot }).inspector.inspect(4242, (view) => view.startedAtMs)).toEqual({ status: 'observed', value: null });
  });

  it('reports a process that restarted under the same PID while looking as changed', async () => {
    let reads = 0;
    const fs = procFs({ '/proc/4242/stat': () => stat(reads++ === 0 ? 777 : 778), '/proc/4242/comm': 'codex\n' }, links, dirs);
    expect(await createLinuxPlatform({ fs }).inspector.inspect(4242, () => 'seen')).toEqual({ status: 'changed' });
  });

  it('fails closed: a missing process, an unreadable fd list, a bad PID, a throwing look', async () => {
    const linux = (fs: ProcFs) => createLinuxPlatform({ fs }).inspector;
    const thrower = () => { throw new Error('boom'); };
    expect(await linux(procFs({ '/proc/4242/stat': stat(777), '/proc/4242/comm': 'codex\n' }, links, dirs)).inspect(4242, thrower)).toEqual({ status: 'unavailable' });
    expect(await linux(procFs({}, {}, {})).inspect(4242, () => 'seen')).toEqual({ status: 'unavailable' });
    expect(await linux(procFs({ '/proc/4242/stat': stat(1), '/proc/4242/comm': 'codex' }, {}, {})).inspect(4242, () => 'seen')).toEqual({ status: 'unavailable' });
    expect(await linux(procFs({}, {}, {})).inspect(1, () => 'seen')).toEqual({ status: 'unavailable' });
    expect(await linux(procFs({}, {}, {})).inspect(Number.NaN, () => 'seen')).toEqual({ status: 'unavailable' });
  });

  it('lists every process with procps, and trusts tmux’s own command name', async () => {
    const run = scripted({ 'ps -e -o pid=,ppid=,comm=,args=': '    1     0 systemd /sbin/init\n  100     1 bash -bash\n  101   100 codex /opt/codex/codex --yolo\n' });
    const linux = createLinuxPlatform({ run });
    expect(await linux.processes.list()).toEqual([
      { pid: 1, ppid: 0, comm: 'systemd', args: '/sbin/init' },
      { pid: 100, ppid: 1, comm: 'bash', args: '-bash' },
      { pid: 101, ppid: 100, comm: 'codex', args: '/opt/codex/codex --yolo' },
    ]);
    expect(await linux.processes.paneCommand('claude', 100)).toBe('claude');
    // A second reader a moment later gets the same look (Q-T1063).
    expect(await linux.processes.list()).toHaveLength(3);
    expect(run.calls).toEqual(['ps -e -o pid=,ppid=,comm=,args=']);
  });

  it('starts the tmux server in a systemd user scope, when there is one (checked once)', async () => {
    const run = scripted({ 'systemd-run --user --scope --quiet --collect true': '' });
    const launcher = createLinuxPlatform({ run }).tmuxServer;
    expect(await launcher.detached(['tmux', '-L', 's', 'new-session'], 'Hestia tmux server (-L s)'))
      .toEqual(['systemd-run', '--user', '--scope', '--quiet', '--collect', '--description=Hestia tmux server (-L s)', 'tmux', '-L', 's', 'new-session']);
    await launcher.detached(['tmux'], 'again');
    expect(run.calls).toHaveLength(1);

    const warn = vi.fn();
    const without = createLinuxPlatform({ run: scripted({ 'systemd-run --user --scope --quiet --collect true': new Error('Failed to connect to bus') }), warn });
    expect(await without.tmuxServer.detached(['tmux'], 'x')).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('macOS: BSD ps and lsof', () => {
  // As macOS 26.7's ps prints them (2026-10-20): comm last, so whole; it is
  // argv[0], a full path when the program was started by its path. One ps
  // for every column a reader needs (Q-T1063): pid, ppid, uid, rss, time, tpgid, comm.
  const COLUMNS = 'ps -A -o pid=,ppid=,uid=,rss=,time=,tpgid=,comm=';
  const ARGS = 'ps -A -ww -o pid=,args=';
  const PROCESS_COLUMNS = [
    '    1     0     0  19840 588:26.02     0 /sbin/launchd',
    ' 4059  2620   501 312000   1:02.50  4059 claude',
    '19076     1   501  52000   0:10.00     0 /Users/me/.codex/packages/standalone/releases/0.163.0-aarch64-apple-darwin/bin/codex',
    '33888 33885   501   4000   0:00.20  4059 -zsh',
    '40000 33888   501   9000   0:00.01     0 /Applications/Some App.app/Contents/MacOS/Some App',
    ' 5000  4999   501   3000   0:00.10  5000 /bin/zsh',
    '',
  ].join('\n');
  const PID_ARGS = [
    '    1 /sbin/launchd',
    ' 4059 claude',
    '19076 /Users/me/.codex/packages/standalone/releases/0.163.0-aarch64-apple-darwin/bin/codex app-server --listen unix://',
    '33888 -zsh',
    ' 5000 /bin/zsh',
    '',
  ].join('\n');

  it('joins the two ps listings into Linux-style rows: comm is a bare name', () => {
    expect(parseDarwinProcessTable(parseDarwinProcessColumns(PROCESS_COLUMNS), PID_ARGS)).toEqual([
      { pid: 1, ppid: 0, comm: 'launchd', args: '/sbin/launchd' },
      { pid: 4059, ppid: 2620, comm: 'claude', args: 'claude' },
      { pid: 19076, ppid: 1, comm: 'codex', args: '/Users/me/.codex/packages/standalone/releases/0.163.0-aarch64-apple-darwin/bin/codex app-server --listen unix://' },
      { pid: 33888, ppid: 33885, comm: 'zsh', args: '-zsh' },
      // Gone before the second listing: no args, still a row.
      { pid: 40000, ppid: 33888, comm: 'Some App', args: '' },
      { pid: 5000, ppid: 4999, comm: 'zsh', args: '/bin/zsh' },
    ]);
    expect(parseDarwinProcessColumns(' 12 1 0 10 0:00.01 -1 /usr/sbin/sshd\nbad line\n')).toEqual([{ pid: 12, ppid: 1, uid: 0, rss: '10', time: '0:00.01', tpgid: -1, comm: '/usr/sbin/sshd' }]);
  });

  it('lists with -A (BSD ps -e means "show the environment")', async () => {
    const run = scripted({ [COLUMNS]: PROCESS_COLUMNS, [ARGS]: PID_ARGS });
    expect((await createDarwinPlatform({ run }).processes.list()).map((row) => row.comm)).toEqual(['launchd', 'claude', 'codex', 'zsh', 'Some App', 'zsh']);
  });

  // tmux on macOS names the executable file: Claude Code's is its version.
  it('names a pane’s command after its foreground process’s argv[0], as tmux on Linux does', async () => {
    const darwin = createDarwinPlatform({ run: scripted({ [COLUMNS]: PROCESS_COLUMNS }) });
    expect(await darwin.processes.paneCommand('2.1.304', 33888)).toBe('claude');
    expect(await darwin.processes.paneCommand('zsh', 5000)).toBe('zsh');
  });

  // ADR 0048: two ps per pane in a poll pass became one ps for the pass.
  // Q-T1063: and one for every reader of the process table within a moment
  // (the panes' foreground processes, the table with arguments, the host's
  // load), in or out of a pass; a moment later it is read again.
  it('answers every reader of the process table from one ps a moment', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const run = scripted({ [COLUMNS]: PROCESS_COLUMNS, [ARGS]: PID_ARGS });
      const darwin = createDarwinPlatform({ run });
      await withPassSnapshot(async () => {
        expect(await darwin.processes.paneCommand('2.1.304', 33888)).toBe('claude');
        expect(await darwin.processes.paneCommand('zsh', 5000)).toBe('zsh');
      });
      expect(await darwin.processes.paneCommand('2.1.304', 33888)).toBe('claude');
      expect(await darwin.processes.list()).toHaveLength(6);
      const load = await darwin.metrics?.processes();
      expect(load?.find((one) => one.pid === 4059)).toMatchObject({ uid: 501, ppid: 2620, rssBytes: 312000 * 1024, cpuSeconds: 62.5, name: 'claude' });
      expect(run.calls).toEqual([COLUMNS, ARGS]);
      vi.advanceTimersByTime(PROCESS_SNAPSHOT_MS + 1);
      await darwin.processes.list();
      expect(run.calls).toEqual([COLUMNS, ARGS, COLUMNS, ARGS]);
    } finally {
      vi.useRealTimers();
    }
  });

  // Q-T1268: every poll pass ran a ps only to name the panes' foreground
  // commands again (about 60 a minute). A pane whose tmux name stays the
  // same keeps its name; a new tmux name, or a long while, reads ps again.
  it('names a pane again from ps only when tmux’s name for it changes, or after a while', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const run = scripted({ [COLUMNS]: PROCESS_COLUMNS });
      const darwin = createDarwinPlatform({ run });
      expect(await darwin.processes.paneCommand('2.1.304', 33888)).toBe('claude');
      for (let pass = 0; pass < 10; pass += 1) {
        vi.advanceTimersByTime(800);
        expect(await darwin.processes.paneCommand('2.1.304', 33888)).toBe('claude');
      }
      expect(run.calls).toEqual([COLUMNS]);
      // tmux names another executable (an updated CLI): ps is read again.
      vi.advanceTimersByTime(800);
      expect(await darwin.processes.paneCommand('2.1.305', 33888)).toBe('claude');
      expect(run.calls).toEqual([COLUMNS, COLUMNS]);
      // The same name long enough: read again.
      vi.advanceTimersByTime(PANE_COMMAND_KEEP_MS + 1);
      expect(await darwin.processes.paneCommand('2.1.305', 33888)).toBe('claude');
      expect(run.calls).toEqual([COLUMNS, COLUMNS, COLUMNS]);
    } finally {
      vi.useRealTimers();
    }
  });

  // Q-T1284: the host status page samples every 2 s, each sample a
  // notifyutil for the thermal level and a sysctl each for swap and memory
  // pressure. One sysctl answers both; the level is read again only after a while.
  it('reads swap and memory pressure in one sysctl, and the thermal level again only after a while', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const SYSCTL = 'sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level';
      const THERMAL = 'notifyutil -g com.apple.system.thermalpressurelevel';
      const run = scripted({ [SYSCTL]: 'total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)\n2\n', [THERMAL]: 'com.apple.system.thermalpressurelevel 0' });
      const metrics = createDarwinPlatform({ run }).metrics!;
      expect(await Promise.all([metrics.swap(), metrics.memoryPressure!()])).toEqual([{ totalBytes: 2048 * 1024 ** 2, usedBytes: 1024 * 1024 ** 2 }, 'warning']);
      expect(await metrics.thermal()).toEqual({ kind: 'pressure', level: 'nominal' });
      vi.advanceTimersByTime(THERMAL_PRESSURE_KEEP_MS - 1);
      expect(await metrics.thermal()).toEqual({ kind: 'pressure', level: 'nominal' });
      expect(run.calls).toEqual([SYSCTL, THERMAL]);
      vi.advanceTimersByTime(1);
      await metrics.thermal();
      expect(run.calls).toEqual([SYSCTL, THERMAL, THERMAL]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not keep a name it could not read from ps', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const run = scripted({ [COLUMNS]: ' 5 1 501 10 0:00.01 0 bash\n' });
      const darwin = createDarwinPlatform({ run });
      expect(await darwin.processes.paneCommand('2.1.304', 77)).toBe('2.1.304');
      vi.advanceTimersByTime(PROCESS_SNAPSHOT_MS + 1);
      expect(await darwin.processes.paneCommand('2.1.304', 77)).toBe('2.1.304');
      expect(run.calls).toEqual([COLUMNS, COLUMNS]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps tmux’s name when the foreground process can’t be found', async () => {
    expect(await createDarwinPlatform({ run: scripted({}) }).processes.paneCommand('2.1.304', null)).toBe('2.1.304');
    expect(await createDarwinPlatform({ run: scripted({ [COLUMNS]: new Error('exit 1') }) }).processes.paneCommand('bash', 5)).toBe('bash');
    expect(await createDarwinPlatform({ run: scripted({ [COLUMNS]: ' 5 1 501 10 0:00.01 0 bash\n' }) }).processes.paneCommand('bash', 5)).toBe('bash');
    expect(await createDarwinPlatform({ run: scripted({ [COLUMNS]: PROCESS_COLUMNS }) }).processes.paneCommand('bash', 77)).toBe('bash');
  });

  // `lsof -n -P -w -p PID -F fn` as macOS 26.7's lsof 4.91 prints it.
  const LSOF = [
    'p4242',
    'fcwd', 'n/Users/me/project',
    'ftxt', 'n/Users/me/.local/bin/codex',
    'ftxt', 'n/usr/lib/dyld',
    'f0', 'n/dev/ttys003',
    'f7', 'n/Users/me/.codex/thread-writer-locks/01a0d313-7e06-7152-8a0a-02677506d4dd.lock',
    'f9', 'n->0x1234abcd',
    '',
  ].join('\n');

  it('reads lsof’s fields: the first txt is the executable, numbered descriptors are the open files', () => {
    expect(parseLsofFields(LSOF)).toEqual({
      exe: '/Users/me/.local/bin/codex',
      openFiles: ['/dev/ttys003', '/Users/me/.codex/thread-writer-locks/01a0d313-7e06-7152-8a0a-02677506d4dd.lock', '->0x1234abcd'],
    });
  });

  it('reads lstart (C locale, local time) as the start', () => {
    expect(lstartMs('Sun Nov 15 23:31:39 2026')).toBe(new Date(2026, 10, 15, 23, 31, 39).getTime());
    expect(lstartMs('Tue Oct 20 15:45:43 2026')).toBe(new Date(2026, 9, 20, 15, 45, 43).getTime());
    expect(lstartMs('日 11月/15 23:31:39 2026')).toBeNull();
  });

  const IDENTITY = 'ps -o lstart=,comm= -p 4242';
  const LSOF_CALL = 'lsof -n -P -w -p 4242 -F fn';

  it('observes one process between two identical start-time readings', async () => {
    const run = scripted({ [IDENTITY]: 'Tue Oct 20 15:45:43 2026     codex\n', [LSOF_CALL]: LSOF });
    const inspection = await createDarwinPlatform({ run }).inspector.inspect(4242, (view) => view);
    expect(inspection).toEqual({ status: 'observed', value: {
      pid: 4242, comm: 'codex', exe: '/Users/me/.local/bin/codex',
      openFiles: parseLsofFields(LSOF).openFiles,
      startedAtMs: new Date(2026, 9, 20, 15, 45, 43).getTime(),
    } });
    expect(run.calls).toEqual([IDENTITY, LSOF_CALL, IDENTITY]);
  });

  it('reports a PID that now belongs to another start or another program as changed', async () => {
    for (const later of ['Tue Oct 20 15:45:44 2026     codex\n', 'Tue Oct 20 15:45:43 2026     node\n', new Error('exit 1')]) {
      let reads = 0;
      const run = scripted({ [IDENTITY]: () => (reads++ === 0 ? 'Tue Oct 20 15:45:43 2026     codex\n' : later), [LSOF_CALL]: LSOF });
      expect(await createDarwinPlatform({ run }).inspector.inspect(4242, () => 'seen')).toEqual({ status: 'changed' });
    }
  });

  it('fails closed: no such process, lsof failing, unparsable ps, a bad PID, a throwing look', async () => {
    const darwin = (answers: Parameters<typeof scripted>[0]) => createDarwinPlatform({ run: scripted(answers) }).inspector;
    const thrower = () => { throw new Error('boom'); };
    expect(await darwin({ [IDENTITY]: 'Tue Oct 20 15:45:43 2026 codex\n', [LSOF_CALL]: LSOF }).inspect(4242, thrower)).toEqual({ status: 'unavailable' });
    expect(await darwin({ [IDENTITY]: new Error('exit 1') }).inspect(4242, () => 'seen')).toEqual({ status: 'unavailable' });
    expect(await darwin({ [IDENTITY]: 'Tue Oct 20 15:45:43 2026 codex\n', [LSOF_CALL]: new Error('exit 1') }).inspect(4242, () => 'seen')).toEqual({ status: 'unavailable' });
    expect(await darwin({ [IDENTITY]: '\n' }).inspect(4242, () => 'seen')).toEqual({ status: 'unavailable' });
    expect(await darwin({}).inspect(0, () => 'seen')).toEqual({ status: 'unavailable' });
  });

  it('needs nothing to keep the tmux server out of the service: launchd abandons its process group', async () => {
    expect(await createDarwinPlatform({ run: scripted({}) }).tmuxServer.detached(['tmux'], 'x')).toBeNull();
  });
});

// This Mac's real ps, lsof and tmux. A copy of /bin/sleep is killed on
// sight by macOS (it is a platform binary), so the stand-in CLI is
// /bin/sleep run with argv[0] set to the CLI's name — which is what ps and
// tmux's pane command go by here.
describe.skipIf(process.platform !== 'darwin')('macOS, live', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); useHostPlatform(null); });

  function scratch(): string {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'host-platform-')));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  async function holding(name: string, file: string): Promise<ChildProcess> {
    const child = spawn('/bin/bash', ['-c', 'exec 7<"$1"; exec -a "$2" /bin/sleep 30', 'hold', file, name], { stdio: 'ignore' });
    cleanups.push(() => child.kill('SIGKILL'));
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    // Until it runs under its name.
    await vi.waitFor(async () => expect(await inspectProcess(child.pid!, (view) => view.comm)).toEqual({ status: 'observed', value: name }), { timeout: 3_000, interval: 20 });
    return child;
  }

  it('sees what a process holds open, and finds it in the process table by name', async () => {
    const dir = scratch();
    const file = path.join(dir, 'held.txt');
    writeFileSync(file, 'x');
    const child = await holding('holder', file);
    const inspection = await inspectProcess(child.pid!, (view) => ({ comm: view.comm, exe: view.exe, held: openFilesIn(view.openFiles, dir) }));
    expect(inspection).toEqual({ status: 'observed', value: { comm: 'holder', exe: '/bin/sleep', held: [file] } });
    const rows = await createHostPlatform().processes.list();
    expect(rows.find((row) => row.pid === child.pid)).toMatchObject({ comm: 'holder', ppid: process.pid });
    expect(await inspectProcess(2 ** 22 + 12345, () => null)).toEqual({ status: 'unavailable' });
  });

  it('still sees open files when started with a PATH that lacks the system\'s sbin (a service or CI runner)', async () => {
    const dir = scratch();
    const file = path.join(dir, 'held.txt');
    writeFileSync(file, 'x');
    const child = await holding('holder', file);
    // 2026-12-08: a self-hosted CI runner ran with …:/usr/bin:/bin, and lsof is in /usr/sbin.
    vi.stubEnv('PATH', '/usr/bin:/bin');
    cleanups.push(() => vi.unstubAllEnvs());
    expect(await inspectProcess(child.pid!, (view) => openFilesIn(view.openFiles, dir))).toEqual({ status: 'observed', value: [file] });
  });

  it('resolves a Codex conversation from the one thread lock its process holds', async () => {
    const home = scratch();
    mkdirSync(path.join(home, 'thread-writer-locks'));
    const id = '01a0d313-7e06-7152-8a0a-02677506d4dd';
    const lock = path.join(home, 'thread-writer-locks', `${id}.lock`);
    writeFileSync(lock, '');
    const child = await holding('codex', lock);
    expect(await observeCodexSession({ pid: child.pid!, home }))
      .toEqual({ status: 'resolved', providerSessionId: id, evidence: 'process_thread_lock' });
  });

  it.skipIf(!hasTmux)('names a tmux pane’s command the way Linux tmux does, not by the executable file', async () => {
    const socket = `hestia-platform-test-${process.pid}`;
    cleanups.push(() => endTmuxServer(socket));
    execFileSync('tmux', ['-L', socket, '-f', '/dev/null', 'new-session', '-d', '-s', 'p', 'exec -a claude /bin/sleep 30']);
    // Until the pane's command has started.
    const [reported, panePid] = await vi.waitFor(() => {
      const [command = '', pid = 0] = execFileSync('tmux', ['-L', socket, 'display-message', '-p', '-t', 'p', '#{pane_current_command}\t#{pane_pid}'], { encoding: 'utf8' }).trim().split('\t').map((v, i) => (i ? Number(v) : v)) as [string, number];
      expect(command).toBe('sleep'); // the executable file's name
      return [command, pid] as const;
    }, { timeout: 3_000, interval: 20 });
    expect(await createHostPlatform().processes.paneCommand(reported, panePid)).toBe('claude');
  });

  // launchd starts the API with no locale: tmux then prints a tab in a
  // display-message format as `_`. The pane's command must not depend on it.
  it.skipIf(!hasTmux)('reads a pane’s command without a UTF-8 locale, as under launchd', async () => {
    const socket = `hestia-platform-test-nolocale-${process.pid}`;
    cleanups.push(() => endTmuxServer(socket));
    execFileSync('tmux', ['-L', socket, '-f', '/dev/null', 'new-session', '-d', '-s', 'p', 'exec -a claude /bin/sleep 30']);
    const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE };
    cleanups.push(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
    delete process.env.LANG;
    delete process.env.LC_ALL;
    delete process.env.LC_CTYPE;
    useSessionSockets(async () => socket);
    cleanups.push(() => useSessionSockets(async () => null));
    await vi.waitFor(async () => expect(await getPaneCurrentCommand('p')).toBe('claude'), { timeout: 3_000, interval: 20 });
  });
});
