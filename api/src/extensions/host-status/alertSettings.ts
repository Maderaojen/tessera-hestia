import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import type { HostStatusAlertSettings } from '../../contract/hostStatus.js';

// Whether the host pushes when a reading stays too high (alerts.ts): a
// host setting, off until the user turns it on, in its own file.

/** Where the switch is kept, in the host's state folder. */
export const alertSettingsPath = (stateDir: string): string => path.join(stateDir, 'host-status-alerts.json');

function decode(value: unknown): HostStatusAlertSettings {
  return { enabled: typeof value === 'object' && value !== null && (value as { enabled?: unknown }).enabled === true };
}

export function alertSettingsStore(file: string): JsonFileStore<HostStatusAlertSettings> {
  return jsonFileStore({ path: file, empty: () => ({ enabled: false }), decode });
}
