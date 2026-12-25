// What the backend needs from the operating system it runs on, as small
// interfaces with one implementation per platform (linux.ts, darwin.ts,
// unsupported.ts), picked once in index.ts. Core code (multiplexer/tmux/, the
// runtime observers) only ever calls these; it never asks which platform
// it is on.

import type { HostMetrics } from '@maderaojen/host-metrics';

export type HostPlatformId = 'linux' | 'darwin' | 'unsupported';

/** One row of the system process table. */
export type ProcessEntry = {
  pid: number;
  ppid: number;
  // The command's name as Linux reports it (/proc/<pid>/comm, ps comm):
  // a bare name, never a path, e.g. `claude`, `codex`, `node`.
  comm: string;
  // The full command line, argv joined by spaces.
  args: string;
};

/** What a runtime observer may look at in one live process. */
export type ProcessView = {
  pid: number;
  // As ProcessEntry.comm.
  comm: string;
  // The executable's path; null when the system does not expose it
  // (permissions, exited process).
  exe: string | null;
  // Every currently open descriptor's target, e.g. a file path or `socket:[…]`.
  openFiles: string[];
  // When it started (epoch ms, to the second on macOS, to the clock tick on
  // Linux); null when it can't be told.
  startedAtMs: number | null;
};

export type ProcessInspection<T> =
  | { status: 'observed'; value: T }
  | { status: 'unavailable' } // unsupported platform, no such process, unreadable
  | { status: 'changed' }; // the PID was reused or restarted while looking

/**
 * Read-only look at one process, fenced by its start time: the view is
 * trusted only when the same process (same PID *and* start time) existed
 * before and after `inspect` ran. Every failure is reported, never thrown,
 * so identity observers fail closed.
 */
export type ProcessInspector = {
  inspect<T>(pid: number, inspect: (view: ProcessView) => T | Promise<T>): Promise<ProcessInspection<T>>;
};

/** The process table, as tmux pane liveness walks it. */
export type ProcessTable = {
  /** Every process on the system. Throws when it can't be read. */
  list(): Promise<ProcessEntry[]>;
  /**
   * The name of the command in the foreground of a tmux pane, as tmux on
   * Linux reports #{pane_current_command} (argv[0]'s base name): given what
   * tmux reported and the pane's root pid. Falls back to `reported`.
   */
  paneCommand(reported: string, panePid: number | null): Promise<string>;
};

/**
 * Starting this install's own tmux server so that stopping or restarting
 * the API service never takes it (and every session in it) along.
 */
export type TmuxServerLauncher = {
  /**
   * The command line that starts `argv` (a `tmux -L … new-session …`)
   * detached from the service, or null to run `argv` as it is.
   */
  detached(argv: readonly string[], description: string): Promise<string[] | null>;
};

/** The service install.sh runs the API as, for what the CLI tells the user. */
export type ServiceManager = {
  /**
   * A command restarting the service install.sh made under this name
   * (shared.ts installedServiceName; the default install's when not
   * given), or null where install.sh makes none.
   */
  restartCommand(serviceName?: string): string | null;
  /**
   * The file the service's output goes to (install.sh points the service
   * there), for the backend to keep it from growing; null where the system
   * keeps the log itself (systemd's journal) or install.sh makes no service.
   */
  logFile(serviceName?: string): string | null;
};

/** This machine's sshd, for what `hestia ssh-authorize` tells the user when it doesn't answer. */
export type SshdInfo = {
  /** Whether sshd being off is a setting the user turns on (macOS: Remote Login). */
  remoteLoginSetting: boolean;
};

/** A Tailscale on this machine, as the host-maintenance extension reads and names it. */
export type TailscaleInstall = {
  /** The CLI, with what reaches the tailscaled in use (a user socket): `[...cli, 'status', '--json']`. */
  cli: readonly string[];
  /**
   * Where it came from, which says who updates it: install.sh's own copy
   * for this user (Linux, ~/.local/bin), the system's package, Homebrew,
   * or the Tailscale app (macOS: standalone or App Store).
   */
  source: 'hestia' | 'package' | 'homebrew' | 'app';
};

/**
 * What `tailscale status --json` says of this machine, in our own terms.
 * Read only by host-platform/tailscale.ts parseTailscaleStatus, the one
 * parser of that output (checked on real samples:
 * api/test/fixtures/tailscale/<version>/).
 */
export type TailscaleStatus = {
  /** Tailscale's own state name: 'Running', 'Stopped', 'NeedsLogin', …; '' when it gave none. */
  backendState: string;
  /** The version of the tailscaled that answers (x.y.z, without its build suffix; not the CLI's own); null when it gave none. */
  version: string | null;
  /** This machine's MagicDNS name, without the trailing dot; null when it has none. */
  dnsName: string | null;
  /** This machine's tailnet addresses (100.x). */
  ipv4: string[];
  /** This machine's tailnet IPv6 addresses (fd7a:…). */
  ipv6: string[];
  /** The names HTTPS certificates can be issued for; empty when the tailnet has no HTTPS. */
  certDomains: string[];
};

/**
 * One HTTPS port `tailscale serve` answers on, and where its "/" goes.
 * Read only by host-platform/tailscale.ts parseServeStatus, the one parser
 * of `tailscale serve status --json` (checked on real samples:
 * api/test/fixtures/tailscale/<version>/serve-status.json).
 */
export type TailscaleServeMapping = {
  httpsPort: number;
  /** The tailnet name it answers as (host.tailnet.ts.net); '' for a port served as raw TCP. */
  host: string;
  /** The "/" handler's proxy target (`http://127.0.0.1:5173`); null when "/" isn't a proxy (files, text) or there is none. */
  proxy: string | null;
};

/** Software on the machine that Hestia relies on but isn't part of it. */
export type HostSoftware = {
  /** The Tailscale that answers, as install.sh picks it; null when there is none. */
  tailscale(): Promise<TailscaleInstall | null>;
  /** What that Tailscale says of this machine; null when there is none or its answer can't be read. */
  tailscaleStatus(): Promise<TailscaleStatus | null>;
  /** What that Tailscale serves (`tailscale serve status --json`); null when there is none or its answer can't be read. */
  tailscaleServe(): Promise<TailscaleServeMapping[] | null>;
};

/** Folders the system guards behind a question to the person at the machine. */
export type FolderPrivacy = {
  /**
   * The folders under `home` (and elsewhere) the system asks about before
   * this process may read inside them; until someone answers, the read just
   * waits (host-platform-caveats: macos.tcc.prompt-blocks). Empty where
   * nothing asks.
   */
  protectedFolders(home: string): readonly string[];
  /**
   * Whether this process may read in all of them without asking (macOS:
   * Full Disk Access, which only the person at the machine can grant, in
   * System Settings; no command, root or not, can). Read without making
   * the system ask anything. `not_applicable` where nothing asks; `unknown`
   * when it can't tell.
   */
  fullAccess(home: string): Promise<FolderAccessStatus>;
  /**
   * Shows, on the machine's own screen, the setting that grants it, with
   * `executable` (this process's program) picked out to add there and on
   * the machine's clipboard, to paste into the setting's file picker.
   * `shown` false where there is no such setting or it couldn't be shown.
   */
  showAccessSetting(executable: string): Promise<{ shown: boolean; copied: boolean }>;
};

export type FolderAccessStatus = 'granted' | 'not_granted' | 'not_applicable' | 'unknown';

/**
 * One place this system keeps what nobody reads through Hestia
 * (denied-paths/index.ts; docs/specs/host-file-reads.md §4.1): `private`,
 * the user's own data (browser profiles, password managers, keychains,
 * messages and mail) — locked, which a later server-checked unlock may
 * open one file of; `system`, the system's virtual files and devices
 * (/dev, /proc, /sys) — never read.
 */
export type PrivateDataPath = { path: string; kind: 'private' | 'system' };

/**
 * Where this system puts other disks (an external drive, a network share)
 * once mounted: folders whose folders are each one disk, most likely first
 * (the host-files extension's starting places, GET /host-files/places).
 */
export type FilePlaces = {
  mountRoots(home: string, user: string): readonly string[];
};

/** Where this system keeps private data, as absolute paths (under `home` and elsewhere). */
export type PrivateData = {
  paths(home: string): readonly PrivateDataPath[];
};

/**
 * A terminal device's line settings, as `stty -a` prints them on this
 * system (terminal/secret.ts reads the flags it needs from either form):
 * for telling a terminal session's pane is asking for a password.
 */
export type TerminalSettings = {
  /** `stty -a` of `tty` (a pane's #{pane_tty}, e.g. /dev/ttys004); null where it can't be read. */
  read(tty: string): Promise<string | null>;
};

/**
 * A TCP socket listening on this machine (host-platform/listening.ts):
 * the address it is bound to (`*`, `0.0.0.0`, `::` for every one;
 * brackets taken off), the interface after a `%` (`lo`), the port, and its
 * process when the system names it — only the backend's own user's
 * processes are named without root. `command` is the system's short name
 * (lsof's may be cut to 15 characters).
 */
export type ListeningSocket = {
  pid: number | null;
  command: string | null;
  uid: number | null;
  address: string;
  interface: string | null;
  port: number;
};

/** When a listening process started (ISO) and the folder it runs in; null where unreadable. */
export type ListenerProcess = { pid: number; startedAt: string | null; cwd: string | null };

/** Who listens on which port (the dev-servers built-in module). */
export type ListeningSockets = {
  /** Every listening TCP socket. Throws when it can't be read. */
  list(): Promise<ListeningSocket[]>;
  /** Start time and folder of these processes; one gone is left out or has nulls. Never throws. */
  details(pids: readonly number[]): Promise<Map<number, ListenerProcess>>;
};

/**
 * What this machine does while nobody is at it, for 遠端控制's 什麼時候連不到
 * (remote-control/away.ts): read, never changed.
 */
export type AwayFacts = {
  /** The service runs with its user logged out (Linux linger); a macOS LaunchAgent doesn't. */
  runsLoggedOut: boolean;
  /** Logs its user in by itself after a restart (macOS automatic login). */
  autoLogin: boolean;
  /** After a restart the disk is unlocked only at the computer (FileVault): no automatic login. */
  unlockAtComputer: boolean;
  /** Minutes idle before it sleeps; null when it doesn't. */
  sleepsAfterMinutes: number | null;
  /** Whether the Tailscale app opens at login; null where it isn't an app that has to, or says nothing. */
  tailscaleOpensAtLogin: boolean | null;
};

export type HostAway = {
  /** Null where nothing is known (an unsupported system). */
  facts(): Promise<AwayFacts | null>;
};

/**
 * The system's store of login secrets (macOS: the Keychain), looked at
 * without ever reading a secret: only when an item last changed, so code
 * that reads a CLI's file copy can tell the file is left over
 * (account-readers/login-expiry.ts, ADR 0028).
 */
export type HostKeychain = {
  /**
   * When the generic-password item with this service name last changed
   * (epoch ms, to the second); null when there is none, it can't be read,
   * or the system keeps no such store. Never throws, never asks the person
   * at the machine anything.
   */
  itemModifiedAt(service: string): Promise<number | null>;
};

export type HostPlatform = {
  readonly id: HostPlatformId;
  readonly privacy: FolderPrivacy;
  readonly privateData: PrivateData;
  readonly places: FilePlaces;
  readonly processes: ProcessTable;
  readonly inspector: ProcessInspector;
  readonly tmuxServer: TmuxServerLauncher;
  readonly service: ServiceManager;
  readonly sshd: SshdInfo;
  readonly terminals: TerminalSettings;
  /**
   * How loaded the machine is — CPU, memory, disks, temperature, processes
   * (@maderaojen/host-metrics, which keeps the platform's own sources);
   * null where there is no reader (the host-status extension says so).
   */
  readonly metrics: HostMetrics | null;
  readonly software: HostSoftware;
  /** Listening TCP sockets; null where there is no reader. */
  readonly listening: ListeningSockets | null;
  readonly away: HostAway;
  readonly keychain: HostKeychain;
};

/** Runs a program and resolves to its stdout; rejects on a non-zero exit. */
export type CommandRunner = (file: string, args: readonly string[], options?: { env?: Record<string, string>; timeoutMs?: number }) => Promise<string>;
