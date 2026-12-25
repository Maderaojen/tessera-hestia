import { HOST_MAINTENANCE_CHECK_MS, type HostMaintenanceReport, type HostSoftwareCheck } from '../../contract/hostMaintenance.js';
import type { HostSoftware } from '../../module-host/types.js';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import { PUSHED_KEPT, type HostMaintenanceState } from './store.js';
import {
  TAILSCALE_BULLETINS_URL, TAILSCALE_RELEASES_URL, parseBulletins, parseLatestRelease, tailscaleCheck, tailscaleUpdate,
} from './tailscale.js';
import { compareVersions } from './versions.js';

// The checks: what is published is asked
// for once a day (HOST_MAINTENANCE_CHECK_MS) and kept in the state folder;
// the versions running here are read again for every report (at most once
// a minute), so an update shows as soon as it's done. A security update
// this host lacks is pushed once.

export type HostMaintenanceDeps = {
  now(): number;
  /** A public file's text; rejects on any failure. */
  fetchText(url: string): Promise<string>;
  software: HostSoftware;
  store: JsonFileStore<HostMaintenanceState>;
  /** install.sh's path, for the command updating what it installed. */
  installScript: string;
  /** Tells every device about a security update (push). */
  notify(check: HostSoftwareCheck): Promise<void>;
};

/** How soon a check asked for by hand may ask the publishers again. */
export const MANUAL_CHECK_GAP_MS = 60_000;
const LOCAL_READ_MS = 60_000;

export type HostMaintenance = {
  report(): Promise<HostMaintenanceReport>;
  /** Asks the publishers now when due (or, `manual`, when not asked in the last minute). */
  check(options?: { manual?: boolean }): Promise<HostMaintenanceReport>;
};

export function createHostMaintenance(deps: HostMaintenanceDeps): HostMaintenance {
  let local: { at: number; checks: Promise<HostSoftwareCheck[]> } | null = null;
  let lastAttempt = 0;
  let running: Promise<void> | null = null;

  async function readLocal(state: HostMaintenanceState): Promise<HostSoftwareCheck[]> {
    const install = await deps.software.tailscale().catch(() => null);
    if (!install) return [tailscaleCheck(null, state.tailscale, null)];
    // The version of the tailscaled that answers (its status), not the CLI's own.
    const status = await deps.software.tailscaleStatus().catch(() => null);
    return [tailscaleCheck(status?.version ?? null, state.tailscale, tailscaleUpdate(install, deps.installScript))];
  }

  async function report(): Promise<HostMaintenanceReport> {
    const state = await deps.store.load();
    if (!local || deps.now() - local.at >= LOCAL_READ_MS) local = { at: deps.now(), checks: readLocal(state) };
    // The local read is kept, but the published side comes from the state as it is now.
    const checks = (await local.checks).map((check) => tailscaleCheck(check.installed, state.tailscale, check.update));
    const failed = !!state.failedAt && (!state.checkedAt || state.failedAt > state.checkedAt);
    return { checks, checkedAt: state.checkedAt, checkFailed: failed };
  }

  async function ask(): Promise<void> {
    lastAttempt = deps.now();
    const state = await deps.store.load();
    const at = new Date(deps.now()).toISOString();
    try {
      const [releases, feed] = await Promise.all([deps.fetchText(TAILSCALE_RELEASES_URL), deps.fetchText(TAILSCALE_BULLETINS_URL)]);
      const latest = parseLatestRelease(JSON.parse(releases));
      if (!latest) throw new Error('no stable version in the releases file');
      await deps.store.save({ ...state, checkedAt: at, failedAt: null, tailscale: { latest, bulletins: parseBulletins(feed) } });
    } catch (error) {
      console.warn('[host-maintenance] could not learn what Tailscale published:', error instanceof Error ? error.message : error);
      await deps.store.save({ ...state, failedAt: at });
      return;
    }
    local = null;
    await pushNew();
  }

  async function pushNew(): Promise<void> {
    const { checks } = await report();
    for (const check of checks) {
      if (check.level !== 'security') continue;
      const key = `${check.id}:${check.bulletins.map((bulletin) => bulletin.fixedIn).sort(compareVersions).at(-1)}`;
      const state = await deps.store.load();
      if (state.pushed.includes(key)) continue;
      await deps.store.save({ ...state, pushed: [...state.pushed, key].slice(-PUSHED_KEPT) });
      await deps.notify(check).catch((error: unknown) => console.warn('[host-maintenance] push failed:', error));
    }
  }

  return {
    report,
    async check(options = {}) {
      const state = await deps.store.load();
      const due = !state.checkedAt || deps.now() - Date.parse(state.checkedAt) >= HOST_MAINTENANCE_CHECK_MS;
      const failedRecently = !!state.failedAt && deps.now() - Date.parse(state.failedAt) < HOST_MAINTENANCE_CHECK_MS / 24;
      const wanted = options.manual ? deps.now() - lastAttempt >= MANUAL_CHECK_GAP_MS : due && !failedRecently;
      if (options.manual) local = null;
      if (wanted) await (running ??= ask().finally(() => { running = null; }));
      return report();
    },
  };
}
