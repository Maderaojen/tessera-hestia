/**
 * 讓誰連進來 (capability host_access; docs/plans/local-mode.md 第 3 階段):
 * which devices may reach this host besides itself. GET /host-access
 * answers it, PUT /host-access changes it. A request a host doesn't let in
 * is answered 403 `host_access_denied` on every route, before the login.
 */

/** The way a request came in: this computer itself (and the app's SSH forward), the tailnet (tailscale serve), or some other relay. */
export type HostAccessWay = 'thisComputer' | 'tailnet' | 'other';

export const HOST_ACCESS_VERSION = 1;

export type HostAccessResponse = {
  version: typeof HOST_ACCESS_VERSION;
  /** Devices on the same tailnet, through tailscale serve. */
  tailnet: boolean;
  /** Devices on the same network (<name>.local): not listened for yet, so never on. */
  localNetwork: boolean;
  /** How the request that read this came in: turning its way off cuts it off too. */
  reachedBy: HostAccessWay;
};

/** PUT /host-access: only what is given changes. */
export type HostAccessUpdate = { tailnet?: boolean };
