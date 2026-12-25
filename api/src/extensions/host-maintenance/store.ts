import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import type { HostSoftwareBulletin } from '../../contract/hostMaintenance.js';
import type { TailscalePublished } from './tailscale.js';

// What the publishers said the last time they were asked, kept across
// restarts so a restarted backend doesn't ask again before the day is up,
// and which security updates were already pushed (each once).

/** Where it is kept, in the host's state folder. */
export const hostMaintenancePath = (stateDir: string): string => path.join(stateDir, 'host-maintenance.json');

export type HostMaintenanceState = {
  checkedAt: string | null;
  failedAt: string | null;
  tailscale: TailscalePublished | null;
  /** `<software>:<version that fixes it>` already pushed; the newest few. */
  pushed: string[];
};

export const PUSHED_KEPT = 20;

const empty = (): HostMaintenanceState => ({ checkedAt: null, failedAt: null, tailscale: null, pushed: [] });

const isString = (value: unknown): value is string => typeof value === 'string';

function decodeBulletin(value: unknown): HostSoftwareBulletin | null {
  const raw = value as Partial<Record<keyof HostSoftwareBulletin, unknown>> | null;
  if (!raw || !isString(raw.id) || !isString(raw.url) || !isString(raw.fixedIn)) return null;
  return { id: raw.id, url: raw.url, fixedIn: raw.fixedIn, publishedAt: isString(raw.publishedAt) ? raw.publishedAt : null };
}

function decode(value: unknown): HostMaintenanceState {
  const raw = value as Partial<Record<keyof HostMaintenanceState, unknown>> | null;
  if (!raw || typeof raw !== 'object') return empty();
  const tailscale = raw.tailscale as { latest?: unknown; bulletins?: unknown } | null | undefined;
  return {
    checkedAt: isString(raw.checkedAt) ? raw.checkedAt : null,
    failedAt: isString(raw.failedAt) ? raw.failedAt : null,
    tailscale: tailscale && typeof tailscale === 'object'
      ? {
        latest: isString(tailscale.latest) ? tailscale.latest : null,
        bulletins: Array.isArray(tailscale.bulletins) ? tailscale.bulletins.flatMap((item) => decodeBulletin(item) ?? []) : [],
      }
      : null,
    pushed: Array.isArray(raw.pushed) ? raw.pushed.filter(isString).slice(-PUSHED_KEPT) : [],
  };
}

export function hostMaintenanceStore(file: string): JsonFileStore<HostMaintenanceState> {
  return jsonFileStore({ path: file, empty, decode });
}
