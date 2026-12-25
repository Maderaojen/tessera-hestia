// How loaded the whole host is, like htop (ADR
// 0051): a built-in extension, api/src/extensions/host-status/, with its
// route under /api/host-status; GET /meta lists HOST_STATUS_CAPABILITY
// while it is there. The host is read only while someone has the page
// open: each GET keeps the sampling going for a short while
// (HOST_STATUS_IDLE_STOP_MS), and nothing is read once nobody asks.
// Hestia's own share (its budget, pace and clear-ups) is upkeep.ts's.

import type { HOST_STATUS_FILES_CAPABILITY, HOST_STATUS_IDLE_CAPABILITY } from './hostStatusUsage.js';

export const HOST_STATUS_MODULE_ID = 'host-status';
export const HOST_STATUS_CAPABILITY = 'host_status';
export type HostStatusCapability = typeof HOST_STATUS_CAPABILITY | typeof HOST_STATUS_IO_CAPABILITY | typeof HOST_STATUS_SESSIONS_CAPABILITY | typeof HOST_STATUS_ALERTS_CAPABILITY
  | typeof HOST_STATUS_IDLE_CAPABILITY | typeof HOST_STATUS_FILES_CAPABILITY;
/**
 * Listed by a host whose samples carry network and disk throughput
 * (`network`, `diskIo`, and their history). A host before it leaves the
 * fields out; a client reads their absence as "this host doesn't say".
 */
export const HOST_STATUS_IO_CAPABILITY = 'host_status_io';
/**
 * Listed by a host whose top programs say which session they run in
 * (HostProcess.session). A host before it leaves the field out.
 */
export const HOST_STATUS_SESSIONS_CAPABILITY = 'host_status_sessions';

/**
 * Listed by a host that can push when a reading stays too high
 * (GET/PUT /api/host-status/alerts; docs/specs/host-status.md §5).
 */
export const HOST_STATUS_ALERTS_CAPABILITY = 'host_status_alerts';

/** Where a reading stands: the app's 正常, 偏高, 過高. */
export type HostStatusLevel = 'normal' | 'warning' | 'danger';

/**
 * Shares (0–1) at and above which a reading is high (warning) or too high
 * (danger). The one source: the app's verdicts and the host's alerts both
 * read these.
 */
export const HOST_STATUS_THRESHOLDS = {
  cpu: { warning: 0.7, danger: 0.9 },
  memory: { warning: 0.8, danger: 0.92 },
  swap: { warning: 0.5, danger: 0.8 },
  disk: { warning: 0.85, danger: 0.95 },
} as const;
export type HostStatusThresholds = { warning: number; danger: number };

/** A temperature whose chip states no limits (a CPU's Tctl, a thermal zone): high from here, too high from there. */
export const HOST_STATUS_TEMPERATURE = { warningCelsius: 80, dangerCelsius: 90 } as const;

export function shareLevel(share: number, thresholds: HostStatusThresholds): HostStatusLevel {
  if (share >= thresholds.danger) return 'danger';
  return share >= thresholds.warning ? 'warning' : 'normal';
}

/** A sensor against its chip's own limits when it states them, else HOST_STATUS_TEMPERATURE. */
export function temperatureLevel(sensor: Pick<HostTemperature, 'celsius' | 'highCelsius' | 'criticalCelsius'>): HostStatusLevel {
  const danger = sensor.criticalCelsius ?? HOST_STATUS_TEMPERATURE.dangerCelsius;
  const warning = sensor.highCelsius ?? Math.min(HOST_STATUS_TEMPERATURE.warningCelsius, danger - 5);
  if (sensor.celsius >= danger) return 'danger';
  return sensor.celsius >= warning ? 'warning' : 'normal';
}

/** macOS's thermal pressure as a level: fair is high, serious and critical too high. */
export const THERMAL_PRESSURE_LEVEL: Record<Extract<HostThermal, { kind: 'pressure' }>['level'], HostStatusLevel> = {
  nominal: 'normal', fair: 'warning', serious: 'danger', critical: 'danger',
};

/** What the alerts watch: the readings with thresholds (not throughput). */
export const HOST_STATUS_ALERT_MEASURES = ['cpu', 'memory', 'swap', 'disk', 'thermal'] as const;
export type HostStatusAlertMeasure = (typeof HOST_STATUS_ALERT_MEASURES)[number];
/** How often the host checks while alerts are on, how long a reading must stay too high, and how long before the same one is told again. */
export const HOST_STATUS_ALERT_CHECK_MS = 60_000;
export const HOST_STATUS_ALERT_SUSTAIN_MS = 5 * 60_000;
export const HOST_STATUS_ALERT_REPEAT_MS = 3 * 60 * 60_000;

/** GET /api/host-status/alerts, and PUT's body and answer: whether the host pushes when a reading stays too high. Off by default. */
export type HostStatusAlertSettings = { enabled: boolean };

/** A session a program runs in: its id and the title the app shows for it (its name, else its project's or folder's name and number). */
export type HostProcessSession = { id: string; title: string };

/** How often the host is read while someone looks, and how often the page asks. */
export const HOST_STATUS_INTERVAL_MS = 2_000;
/** How many readings the history keeps (about three minutes at the interval): the page's trend window. */
export const HOST_STATUS_HISTORY_MAX = 90;
/** Sampling stops this long after the last GET. */
export const HOST_STATUS_IDLE_STOP_MS = 10_000;

/**
 * Whose a process is: Hestia's backend itself, an AI CLI (Claude Code,
 * Codex, Agy — by program name), the signed-in user's other
 * programs, or the system's (another user's, root's).
 */
export type HostProcessGroup = 'hestia' | 'ai' | 'mine' | 'system';

/** One process: its program name only — never its path or arguments (they can carry tokens, paths, accounts). */
export type HostProcess = {
  pid: number;
  name: string;
  group: HostProcessGroup;
  /** Percent of one core since the sample before (100 = one core busy); null for a process new since then. */
  cpuPercent: number | null;
  memoryBytes: number;
  /**
   * The Hestia session whose terminal it runs in (it or a parent is that
   * session's pane), null for any other program. Absent from a host without
   * HOST_STATUS_SESSIONS_CAPABILITY.
   */
  session?: HostProcessSession | null;
};

/** What a disk holds for Hestia: its own data (the state folder), the user's home. */
export type HostDiskRole = 'state' | 'home';
export type HostDisk = { roles: HostDiskRole[]; totalBytes: number; usedBytes: number; availableBytes: number };

export type HostTemperature = {
  /** The driver's name and the sensor's label (`k10temp`, `Tctl`): technical names, as the system gives them. */
  chip: string;
  label: string | null;
  celsius: number;
  highCelsius: number | null;
  criticalCelsius: number | null;
  cpu: boolean;
};

/**
 * Linux: the temperatures themselves. macOS: only the thermal pressure
 * level the system posts (temperatures need root there).
 */
export type HostMemoryPressure = 'normal' | 'warning' | 'critical';

/** macOS's memory pressure as a level: warning is high, critical too high. */
export const MEMORY_PRESSURE_LEVEL: Record<HostMemoryPressure, HostStatusLevel> = { normal: 'normal', warning: 'warning', critical: 'danger' };

export type HostThermal =
  | { kind: 'sensors'; sensors: HostTemperature[] }
  | { kind: 'pressure'; level: 'nominal' | 'fair' | 'serious' | 'critical' }
  | { kind: 'unavailable' };

/** The physical network interfaces' throughput, bytes per second: in total and each (VPN tunnels and containers' virtual interfaces left out). */
export type HostNetwork = {
  receivedBytesPerSecond: number;
  sentBytesPerSecond: number;
  interfaces: { name: string; receivedBytesPerSecond: number; sentBytesPerSecond: number }[];
};

/** The whole physical disks' throughput, bytes per second: in total and each (partitions, disk images and volumes layered on a disk left out). */
export type HostDiskIo = {
  readBytesPerSecond: number;
  writtenBytesPerSecond: number;
  disks: { name: string; readBytesPerSecond: number; writtenBytesPerSecond: number }[];
};

/** One reading of the host. A part that couldn't be read is null. */
export type HostStatusSample = {
  at: string;
  /** Busy share 0–1, the machine's and each core's; null on the first sample (usage needs a reading before). */
  cpu: { total: number; cores: number[] } | null;
  cores: number;
  memory: { totalBytes: number; usedBytes: number; availableBytes: number; cachedBytes: number | null } | null;
  swap: { totalBytes: number; usedBytes: number } | null;
  /**
   * macOS's memory pressure (Activity Monitor's): there swap grows as it is
   * needed, so its share says little and the app judges swap by this
   * instead. Null on Linux or when unread; absent from a host before
   * 2026-11-07.
   */
  memoryPressure?: HostMemoryPressure | null;
  disks: HostDisk[] | null;
  /** 1, 5 and 15 minutes. */
  load: [number, number, number];
  uptimeSeconds: number;
  thermal: HostThermal;
  /** The processes using the most CPU and the most memory, most first (HOST_STATUS_TOP each); null when they couldn't be read. */
  topByCpu: HostProcess[] | null;
  topByMemory: HostProcess[] | null;
  /**
   * Throughput since the sample before; null on the first sample or where it
   * can't be read. Absent (not null) from a host without HOST_STATUS_IO_CAPABILITY.
   */
  network?: HostNetwork | null;
  diskIo?: HostDiskIo | null;
  /**
   * What each session's programs hold together (every program under its
   * tmux pane, not only the top ones), the sessions with any; null when the
   * programs couldn't be read. Absent from a host before 2026-12-16
   * (HOST_STATUS_IDLE_CAPABILITY's 工作階段 reads it).
   */
  sessionUsage?: HostSessionUsage[] | null;
};

/** One session's programs together: their memory and CPU use (one core = 100; null on the first sample). */
export type HostSessionUsage = { id: string; memoryBytes: number; cpuPercent: number | null };

/** How many processes each top list has (a host before 2026-10-28 sent 8). */
export const HOST_STATUS_TOP = 10;

/**
 * One point of the history. `cpu` and `memory` are shares 0–1; the rest,
 * absent from a host without HOST_STATUS_IO_CAPABILITY, are the headline
 * temperature in °C (the CPU's sensor, else the hottest; null on macOS) and
 * the network's and disks' total bytes per second (received + sent, read +
 * written).
 */
export type HostStatusPoint = {
  at: string;
  cpu: number | null;
  memory: number | null;
  temperature?: number | null;
  network?: number | null;
  diskIo?: number | null;
};

/** How far back a heavy job freed from being stuck is still listed (hours). */
export const HOST_STATUS_STUCK_WINDOW_HOURS = 12;

/**
 * A heavy job (tests, browser tests, builds queued on the host) found stuck
 * holding its place: `holder-gone`, the queue's process that started it is
 * gone but what it started still holds the place; `left-behind`, the job
 * ended (`endedAt`) but what it started still holds the place; `no-progress`, nothing
 * for far longer than it usually takes. `holders`: the programs really
 * holding it (pid and command, cut short); `waitingBehind`: the labels of
 * the jobs waiting for a place when it was found; `resolvedAt`: the place
 * is free again (listed for HOST_STATUS_STUCK_WINDOW_HOURS after).
 */
export type HostStuckJob = {
  label: string;
  reason: 'holder-gone' | 'left-behind' | 'no-progress';
  startedAt: string;
  detectedAt: string;
  lastActivityAt?: string;
  endedAt?: string;
  holders: { pid: number; command: string }[];
  waitingBehind: string[];
  resolvedAt?: string;
};

/** GET /api/host-status */
export type HostStatusReport = {
  platform: 'linux' | 'darwin' | 'unsupported';
  intervalMs: number;
  /** The newest sample; null where the platform can't be read. */
  latest: HostStatusSample | null;
  /** The samples since the page opened, oldest first (a few minutes at most). */
  history: HostStatusPoint[];
  /**
   * Heavy jobs found stuck, those still holding their place first
   * (2026-11-23, only added). Absent: this host doesn't say (no heavy-run,
   * or a Hestia from before); empty: none.
   */
  stuck?: HostStuckJob[];
};
