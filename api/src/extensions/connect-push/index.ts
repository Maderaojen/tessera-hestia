import { CONNECT_PUSH_CAPABILITY, CONNECT_PUSH_MODULE_ID } from '../../contract/connectPush.js';
import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createConnectPushRouter } from './router.js';

// Pushing this host's connection to a device that only shows a QR code
// (ADR 0049), as a built-in module (ADR 0044, ADR 0070):
// main.ts loads it on one tagged line; HESTIA_EXTENSIONS_DISABLED=connect-push
// leaves it out. Taking it out is this folder, that line, and the app's
// features/connect-push/ (the spec lists every place).

export function createConnectPushModule(host: ModuleHost): HestiaModule {
  const { pairing, auth } = host;
  const router = createConnectPushRouter({
    // The one switch for 讓新裝置登入, shared with the other ways (connect-simplify.md phase 3).
    store: pairing.joining,
    publicUrl: () => process.env.HESTIA_PUBLIC_URL,
    codes: { issue: pairing.issue, status: pairing.status, cancel: pairing.cancel, revoke: pairing.revoke, persistRevocations: pairing.persistRevocations },
    ttlMs: pairing.ttlMs,
    backendUrl: pairing.backendUrl,
    account: auth.account,
    pusher: auth.granter,
    requireLogin: auth.requireLogin,
    http: host.http,
  });
  return { id: CONNECT_PUSH_MODULE_ID, capabilities: [CONNECT_PUSH_CAPABILITY], routes: [{ path: '/connect-push', router }] };
}
