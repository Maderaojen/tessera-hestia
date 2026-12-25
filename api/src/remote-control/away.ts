// 什麼時候連不到 (contract/remoteControl.ts RemoteAway): what keeps other
// devices from this host while nobody is at it, from what the platform
// reads (host-platform/away.ts). The settings page, `hestia connect` and
// the installer each say it in their own words.
import type { RemoteAway } from '../contract/remoteControl.js';
import type { AwayFacts, HostPlatformId } from '../host-platform/types.js';

export function remoteAway(platform: HostPlatformId, facts: AwayFacts | null): RemoteAway | null {
  if (!facts || (platform !== 'darwin' && platform !== 'linux')) return null;
  return {
    platform: platform === 'darwin' ? 'macos' : 'linux',
    afterLogout: facts.runsLoggedOut ? 'keeps' : 'stops',
    afterRestart: facts.runsLoggedOut || facts.autoLogin ? 'starts' : facts.unlockAtComputer ? 'loginAtComputer' : 'login',
    sleepsAfterMinutes: facts.sleepsAfterMinutes,
    tailscaleOpensAtLogin: facts.runsLoggedOut ? null : facts.tailscaleOpensAtLogin,
  };
}
