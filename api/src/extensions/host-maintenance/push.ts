import os from 'node:os';
import type { HostSoftwareCheck } from '../../contract/hostMaintenance.js';
import { shortHostName } from '../../contract/hosts.js';
import { t } from '../../i18n/index.js';
import type { ModuleHost } from '../../module-host/types.js';
import { HOST_MAINTENANCE_ADDRESS } from './paths.js';

// A security update as a push (api/src/i18n/locales/*/hostMaintenance.json),
// in the host's language; a tap opens 主機軟體. One tag a host and software,
// so a later one replaces it on the device.

const NAMES: Record<HostSoftwareCheck['id'], string> = { tailscale: 'Tailscale' };

export function securityText(check: HostSoftwareCheck, host: string): { title: string; body: string } {
  const fixedIn = check.bulletins.map((bulletin) => bulletin.fixedIn).at(0) ?? check.latest ?? '';
  return {
    title: t('hostMaintenance.push.title'),
    body: t('hostMaintenance.push.security', { host, name: NAMES[check.id], version: check.installed ?? '', fixedIn }),
  };
}

export async function pushSecurityUpdate(push: ModuleHost['push'], check: HostSoftwareCheck): Promise<void> {
  const host = shortHostName(os.hostname());
  await push.send({ ...securityText(check, host), url: HOST_MAINTENANCE_ADDRESS, tag: `host-maintenance:${host}:${check.id}` }, { event: 'host_maintenance.security' });
}
