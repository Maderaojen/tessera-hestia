import { DEVICE_APPROVAL_CAPABILITY, DEVICE_APPROVAL_MODULE_ID } from '../../contract/deviceApproval.js';
import type { HestiaModule, ModuleHost, ModuleRoute } from '../../module-host/types.js';
import { createRequestStore } from './requests.js';
import { createDeviceApprovalRouters } from './router.js';

// Approving another device's sign-in from a signed-in phone, as a built-in module (ADR 0044,
// ADR 0070) on the module host's ports: main.ts adds it to the modules for its signed-in routes and
// capability, and passes its open routes to createApp's publicRoutes —
// which only main.ts does; an optional module (api/modules/*) has no way to
// add routes in front of the login. Taking it out is this folder, its lines
// in main.ts, contract/deviceApproval.ts and the app's pieces (the spec
// lists every place).

export function createDeviceApprovalModule(host: ModuleHost): { module: HestiaModule; publicRoutes: ModuleRoute[] } {
  const { pairing, auth } = host;
  const requests = createRequestStore({ issue: pairing.issue, status: pairing.status, cancel: pairing.cancel, revoke: pairing.revoke });
  const { open, signedIn } = createDeviceApprovalRouters({
    // The one switch for 讓新裝置登入, shared with the other ways (connect-simplify.md phase 3).
    store: pairing.joining,
    requests,
    account: auth.account,
    approver: auth.granter,
    source: auth.source,
    lockout: auth.lockout,
    persistRevocations: pairing.persistRevocations,
    requireLogin: auth.requireLogin,
    http: host.http,
  });
  return {
    module: { id: DEVICE_APPROVAL_MODULE_ID, capabilities: [DEVICE_APPROVAL_CAPABILITY], routes: [{ path: '/device-approval', router: signedIn }] },
    publicRoutes: [{ path: '/device-approval', router: open }],
  };
}
