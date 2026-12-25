// Software on the host that isn't Hestia but keeps it safe (docs/specs/
// host-maintenance.md): which version runs, whether a newer one or a
// security fix is out, and how it is updated — by Hestia itself when Hestia
// installed it, else by the user on the host (some of it needs root). A
// built-in extension, api/src/extensions/host-maintenance/, with its route
// under /api/host-maintenance; GET /meta lists HOST_MAINTENANCE_CAPABILITY
// while it is there.

export const HOST_MAINTENANCE_MODULE_ID = 'host-maintenance';
export const HOST_MAINTENANCE_CAPABILITY = 'host_maintenance';
export type HostMaintenanceCapability = typeof HOST_MAINTENANCE_CAPABILITY;

/** How often the host asks the publishers what is out (it re-reads its own versions on every request). */
export const HOST_MAINTENANCE_CHECK_MS = 24 * 60 * 60 * 1000;

/** The software looked after; one entry each in a report. */
export type HostSoftwareId = 'tailscale';
export const HOST_SOFTWARE_IDS: readonly HostSoftwareId[] = ['tailscale'];

/**
 * How it stands, worst first:
 * - `security`: a security fix is out that this version lacks;
 * - `update`: a newer release is out, with no security fix this version lacks;
 * - `current`: the newest release (or newer);
 * - `unknown`: not installed here, or what's out couldn't be learned.
 */
export type HostSoftwareLevel = 'security' | 'update' | 'current' | 'unknown';

/** A publisher's security notice this version lacks the fix for. */
export type HostSoftwareBulletin = {
  /** The publisher's id, e.g. TS-2026-014. */
  id: string;
  /** Its page. */
  url: string;
  /** The first version with the fix. */
  fixedIn: string;
  /** ISO date. */
  publishedAt: string | null;
};

/**
 * Who updates it, and how:
 * - `hestia`: Hestia installed it, and its install script updates it
 *   (`command`, run on the host as the user; no root);
 * - `command`: a command the user runs on the host (`root`: needs sudo);
 * - `app`: an app that updates itself (its own menu, or the App Store).
 */
export type HostSoftwareUpdate =
  | { by: 'hestia'; command: string }
  | { by: 'command'; command: string; root: boolean }
  | { by: 'app' };

export type HostSoftwareCheck = {
  id: HostSoftwareId;
  /** The version running here; null when it isn't installed or doesn't answer. */
  installed: string | null;
  /** The newest release; null until it has been learned. */
  latest: string | null;
  level: HostSoftwareLevel;
  /** The security notices this version lacks the fix for, newest first. */
  bulletins: HostSoftwareBulletin[];
  /** null when it isn't installed here. */
  update: HostSoftwareUpdate | null;
};

export type HostMaintenanceReport = {
  checks: HostSoftwareCheck[];
  /** When the publishers were last asked (ISO); null before the first time. */
  checkedAt: string | null;
  /** The last time asking failed, when that is after the last success. */
  checkFailed: boolean;
};
