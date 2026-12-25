// 能從哪裡連: whether another device can reach this host each way, the
// host's own finding, one line each on the remote control page. Tailscale
// first: it works at home and away (the user, 11-11: 「預設用 Tailscale，
// 不想裝或不會用 Tailscale 才提供第二種」); the local network and the
// internet go through SSH (the app's SSH way).
// Each look is short and nothing is changed: what is missing is said, the
// person sets it up.
import type { SshEndpoint } from '../contract/sshAuthorize.js';
import type { RemoteAway, RemoteWayState } from '../contract/remoteControl.js';
import type { TailscaleServeMapping, TailscaleStatus } from '../host-platform/types.js';
import type { SshdBanner } from '../ssh-access/sshdInfo.js';
import { servedHere } from './inUse.js';

export type WayDeps = {
  /** This backend's port, which `tailscale serve` would send to. */
  port: number;
  tailscaleStatus(): Promise<TailscaleStatus | null>;
  tailscaleServe(): Promise<TailscaleServeMapping[] | null>;
  /** sshd's port (sshd_config, else 22). */
  sshPort(): Promise<number>;
  banner(port: number): Promise<SshdBanner>;
  /** SSH being off is a setting the person turns on (macOS 遠端登入). */
  remoteLoginSetting: boolean;
  outsideAddress(): Promise<SshEndpoint | null>;
  /** 什麼時候連不到 (away.ts); absent where nobody asked. */
  away?(): Promise<RemoteAway | null>;
};

export async function remoteWays(deps: WayDeps): Promise<RemoteWayState[]> {
  const [status, serve, sshUp, outside] = await Promise.all([
    deps.tailscaleStatus().catch(() => null),
    deps.tailscaleServe().catch(() => null),
    deps.sshPort().then((port) => deps.banner(port)).then((banner) => banner.kind === 'banner', () => false),
    deps.outsideAddress().catch(() => null),
  ]);
  const running = status !== null && status.backendState === 'Running';
  const served = !!serve && servedHere(serve, deps.port) !== null;
  const tailscale: RemoteWayState = !status
    ? { way: 'tailscale', ready: false, missing: 'tailscale_missing' }
    : !running
      ? { way: 'tailscale', ready: false, missing: 'tailscale_off' }
      : served || sshUp
        ? { way: 'tailscale', ready: true, missing: null }
        : { way: 'tailscale', ready: false, missing: 'tailscale_unused' };
  const sshMissing = deps.remoteLoginSetting ? 'ssh_off' : 'ssh_missing';
  return [
    tailscale,
    sshUp ? { way: 'lan', ready: true, missing: null } : { way: 'lan', ready: false, missing: sshMissing },
    outside && sshUp ? { way: 'internet', ready: true, missing: null } : { way: 'internet', ready: false, missing: outside ? sshMissing : 'no_address' },
  ];
}
