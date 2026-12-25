// 「某某加了一台新裝置」(the user's decision 2, 2026-11-16): each time a
// paired device adds another (加一台裝置 on it, or approving or sending to
// a device without a camera), every device that takes notifications is
// told — the computer among them — so a login added by someone who took a
// phone doesn't go unnoticed; the list then says 由某某加入, and it can be
// removed at once.
import { onDeviceAddedByAnother } from '../auth/pairing.js';
import { t } from '../i18n/index.js';
import { sendToAll } from '../push/index.js';

export function noticeDevicesAdded(send: typeof sendToAll = sendToAll): () => void {
  return onDeviceAddedByAnother(({ device, by }) => {
    const body = by
      ? t(device ? 'push.device.addedBy' : 'push.device.addedByUnnamed', { by, device: device ?? '' })
      : t(device ? 'push.device.added' : 'push.device.addedUnnamed', { device: device ?? '' });
    void send({ title: t('push.reminder.title'), body, url: '/settings/remote-control', tag: 'hestia-device-added' }, { event: 'device.added' })
      .catch((error: unknown) => console.warn('[remote-control] the device-added notice was not sent', error));
  });
}
