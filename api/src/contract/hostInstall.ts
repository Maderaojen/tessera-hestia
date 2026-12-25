// What Hestia put on this host, and taking it off (docs/plans/
// remote-install.md §7): the folders, the user service, the command and
// the tools of its own — seen in the app's 這台主機, removed with one
// press there. A built-in extension, api/src/extensions/host-install/,
// with its routes under /api/host-install; GET /meta lists
// HOST_INSTALL_CAPABILITY while it is there.

export const HOST_INSTALL_MODULE_ID = 'host-install';
export const HOST_INSTALL_CAPABILITY = 'host_install';
export type HostInstallCapability = typeof HOST_INSTALL_CAPABILITY;

/** GET /api/host-install. */
export type HostInstallReport = {
  v: 1;
  /** The backend's own version (its package version). */
  version: string;
  /** The release this was installed from (vX.Y.Z), null from a source checkout. */
  release: string | null;
  /** Where the program is. */
  programDir: string;
  /** Sessions, notes, settings: kept when Hestia is removed. */
  dataDir: string;
  /** The user service that keeps it running (systemd --user or launchd). */
  service: string;
  /** The command in ~/.local/bin. */
  command: string;
  /** Node.js and tmux the installer put in this user's folders, when it did. */
  ownNode: string | null;
  ownTmux: string | null;
  /**
   * Whether the app may remove it: installed from a release (a source
   * checkout is a developer's own, removed by hand), with its install.sh.
   */
  removable: boolean;
  /** Whether the app may upgrade it (a release install; with host_install_upgrade). Absent from a backend before it. */
  upgradable?: boolean;
};

/** POST /api/host-install/uninstall: 202 with this, once the removal has started (the backend stops within seconds). */
export type HostUninstallStarted = { started: true; log: string };

// Upgrading it: the app, newer than this
// host's Hestia, asks it to run the release's one-line installer in the
// background — downloaded and checked here first (SHA256SUMS against the
// release public key the first install saved, install.sh against
// SHA256SUMS), and that installer never goes back to an older version. GET
// /meta lists HOST_INSTALL_UPGRADE_CAPABILITY where these routes are.
export const HOST_INSTALL_UPGRADE_CAPABILITY = 'host_install_upgrade';
export type HostInstallUpgradeCapability = typeof HOST_INSTALL_UPGRADE_CAPABILITY;

/** POST /api/host-install/upgrade's body: the version the app is; nothing happens when this host is already that or newer. */
export type HostUpgradeRequest = { atLeast: string };

/**
 * POST /api/host-install/upgrade: 202 `{ started: true }` once the checked
 * installer runs (the backend restarts within minutes); 200 with why not
 * otherwise. 409 for an install the app doesn't upgrade (a source checkout).
 */
export type HostUpgradeAnswer =
  | { started: true; from: string }
  | { started: false; reason: 'current' | 'running' | 'download' | 'signature' | 'checksum' | 'no_key' };

/** GET /api/host-install/upgrade: the last upgrade's state. */
export type HostUpgradeStatus = {
  v: 1;
  state: 'idle' | 'running' | 'done' | 'failed';
  /** The release it started from. */
  from: string | null;
  startedAt: number | null;
  exitCode: number | null;
  /** The installer's last line, for showing. */
  lastLine: string | null;
};

/** A release version, vX.Y.Z or X.Y.Z, a beta with -beta.N: the one rule the router, the service and compareVersions use. */
export const RELEASE_VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;
const VERSION = RELEASE_VERSION;

/**
 * Compares two release versions (vX.Y.Z or X.Y.Z, a beta -beta.N before its
 * release): 1 when a is newer, -1 when older, 0 the same; null when either
 * isn't one.
 */
export function compareReleaseVersions(a: string, b: string): -1 | 0 | 1 | null {
  const x = VERSION.exec(a.trim());
  const y = VERSION.exec(b.trim());
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return d > 0 ? 1 : -1;
  }
  const bx = x[4] === undefined ? Infinity : Number(x[4]);
  const by = y[4] === undefined ? Infinity : Number(y[4]);
  return bx === by ? 0 : bx > by ? 1 : -1;
}
