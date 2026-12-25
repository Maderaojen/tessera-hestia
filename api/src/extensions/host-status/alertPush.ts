import type { HostStatusAlertMeasure } from '../../contract/hostStatus.js';
import { t, type MessageKey } from '../../i18n/index.js';
import type { ModuleHost } from '../../module-host/types.js';
import type { AlertMessage } from './alerts.js';

// An alert as a push (api/src/i18n/locales/*/hostStatus.json), in the
// host's language; a tap opens 主機狀態. One tag a measure, so a "back to
// normal" replaces its "too high" on the device.

const HIGH: Record<HostStatusAlertMeasure, MessageKey> = {
  cpu: 'hostStatus.alert.cpu',
  memory: 'hostStatus.alert.memory',
  swap: 'hostStatus.alert.swap',
  disk: 'hostStatus.alert.disk',
  thermal: 'hostStatus.alert.thermal',
};
const NORMAL: Record<HostStatusAlertMeasure, MessageKey> = {
  cpu: 'hostStatus.alert.cpuNormal',
  memory: 'hostStatus.alert.memoryNormal',
  swap: 'hostStatus.alert.swapNormal',
  disk: 'hostStatus.alert.diskNormal',
  thermal: 'hostStatus.alert.thermalNormal',
};

export function alertText(message: AlertMessage): { title: string; body: string } {
  const title = t('hostStatus.alert.title');
  if (message.kind === 'normal') return { title, body: t(NORMAL[message.measure]) };
  if (message.measure === 'thermal' && message.value.celsius === undefined) return { title, body: t('hostStatus.alert.thermalPressure', { minutes: message.minutes }) };
  const value = message.value.celsius !== undefined ? `${message.value.celsius} °C` : `${message.value.percent ?? 0}%`;
  return { title, body: t(HIGH[message.measure], { value, minutes: message.minutes }) };
}

export async function sendAlert(push: ModuleHost['push'], message: AlertMessage): Promise<void> {
  const { title, body } = alertText(message);
  await push.send({ title, body, url: '/host-status', tag: `host-status:${message.measure}` }, { event: 'host_status.alert' });
}
