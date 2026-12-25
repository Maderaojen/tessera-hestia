import { granterForRequest, persistSessionRevocations, revokePairing, sessionAccountForRequest } from '../auth/index.js';
import { cancelPairingCode, issuePairingCode, pairingStatus } from '../auth/pairing.js';
import { PAIRING_CODE_TTL_MS } from '../config.js';
import { DEVICE_INVITE_CAPABILITY, DEVICE_INVITE_MODULE_ID } from '../contract/deviceInvite.js';
import type { HestiaModule } from '../module-host/types.js';
import { createDeviceInviteRouter } from './router.js';
import { openSshInvite } from './sshInvite.js';
import { joiningSwitch } from '../remote-control/shared.js';

// Sharing the connection from a logged-in device,
// as a built-in module: main.ts adds it to the optional ones, so its routes
// and capability come in the way theirs do. Unlike api/modules/*, it ships
// in the public release. Taking it out is this folder, the line in main.ts,
// contract/deviceInvite.ts and the app's features/device-invite/ (the spec
// lists every place).

export function createDeviceInviteModule(): HestiaModule {
  const router = createDeviceInviteRouter({
    store: joiningSwitch(),
    publicUrl: () => process.env.HESTIA_PUBLIC_URL,
    codes: {
      issue: issuePairingCode,
      status: pairingStatus,
      cancel: cancelPairingCode,
      revoke: revokePairing,
      persistRevocations: persistSessionRevocations,
    },
    ttlMs: PAIRING_CODE_TTL_MS,
    account: sessionAccountForRequest,
    inviter: granterForRequest,
    openSsh: openSshInvite,
  });
  return { id: DEVICE_INVITE_MODULE_ID, capabilities: [DEVICE_INVITE_CAPABILITY], routes: [{ path: '/device-invite', router }] };
}
