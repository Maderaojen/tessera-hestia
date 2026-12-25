// Moving the devices' SSH ways to the SSH listener (ssh-forward/listener.ts;
// docs/specs/ssh-servers.md §3.3, 經 SSH 轉送的請求, 2026-11-17). Before,
// a device key's line allowed only the API's own port, where a request
// through it looks like this computer. Now:
// 1. Every line Hestia writes allows both ports (authorize.ts
//    devicePorts), and at each start the lines written before get the
//    listener's port too (noCommandOnStart.ts → planUpgrade's move): an app
//    that knows nothing of the listener keeps working, and one that does
//    can move there.
// 2. An app that knows the listener forwards there (the QR code's fp, the
//    answers' forwardPort; a saved SSH way asks GET /ssh-access/device and
//    moves). Once a request of its arrives on the listener it says which
//    key it signs in with (POST /ssh-access/forward-used), and that key's
//    line loses the API's own port (planNarrowToForward). From then on that
//    device is 'ssh' and nothing else — with remote control off, it can't
//    reach Hestia at all.
// 3. Ends 2026-12-15 (docs/internal/watch-list.md W28): the API's own port
//    stops being written and comes off every line still carrying it; an
//    app that never moved then needs updating. Remove this file then.
import { narrowToForward, parsePublicKey } from './authorizedKeys.js';
import type { SshHostDeps } from './authorize.js';
import type { SshForwardUsedResult } from '../contract/sshAccess.js';

/** Narrows `publicKey`'s line to the SSH listener, for a request that came through it. */
export async function forwardUsed(
  publicKey: string,
  deps: Pick<SshHostDeps, 'files' | 'hestiaPort' | 'forwardPort'>,
): Promise<SshForwardUsedResult | 'invalid'> {
  const key = parsePublicKey(publicKey);
  if (!key) return 'invalid';
  const forward = deps.forwardPort();
  if (forward === null) return 'not_ready';
  return narrowToForward(deps.files, key, { from: deps.hestiaPort, to: forward });
}
