import os from 'node:os';
import type { AwayFacts, CommandRunner, HostAway } from './types.js';

// What keeps other devices from this machine while nobody is at it (caveat macos.session.away,
// docs/reference/host-platform-caveats.md)
// (types.ts AwayFacts), for 遠端控制's 什麼時候連不到. Each look is a short
// read of a setting; one that fails counts as the safe answer (not set).
//
// macOS (verified on macOS 26.7, Tailscale 1.9x standalone, 2026-11-16):
//   - install.sh's LaunchAgent runs only while its user is logged in.
//   - automatic login: /Library/Preferences/com.apple.loginwindow autoLoginUser.
//   - FileVault: `fdesetup isactive` prints true (exit 0) or false (exit 1);
//     on, there is no automatic login and the disk is unlocked at the Mac.
//   - sleep: `pmset -g`'s "sleep N" line, minutes, 0 = never.
//   - the Tailscale app keeps "open at login" as TailscaleStartOnLogin in
//     its defaults: io.tailscale.ipn.macsys (standalone) or
//     io.tailscale.ipn.macos (App Store); an internal detail, not documented.
// Linux: a user service keeps running logged out with linger
// (`loginctl show-user`); its Tailscale is a service too, nothing to open.

/** `pmset -g`'s idle sleep in minutes; null for never (0) or no line. */
export function parsePmsetSleep(output: string): number | null {
  const match = /^\s*sleep\s+(\d+)/m.exec(output);
  const minutes = match ? Number(match[1]) : 0;
  return minutes > 0 ? minutes : null;
}

/** A defaults boolean as `defaults read` prints it; null when it isn't one. */
function parseDefaultsBool(output: string): boolean | null {
  const value = output.trim();
  if (value === '1' || value === 'true' || value === 'YES') return true;
  if (value === '0' || value === 'false' || value === 'NO') return false;
  return null;
}

const TAILSCALE_DEFAULTS = ['io.tailscale.ipn.macsys', 'io.tailscale.ipn.macos'];

export function darwinAway(run: CommandRunner, user: string = os.userInfo().username): HostAway {
  const read = (args: string[]) => run(args[0]!, args.slice(1), { timeoutMs: 3_000 }).catch(() => null);
  return {
    async facts(): Promise<AwayFacts> {
      const [autoLoginUser, fileVault, pmset, ...tailscale] = await Promise.all([
        read(['defaults', 'read', '/Library/Preferences/com.apple.loginwindow', 'autoLoginUser']),
        read(['fdesetup', 'isactive']),
        read(['pmset', '-g']),
        ...TAILSCALE_DEFAULTS.map((domain) => read(['defaults', 'read', domain, 'TailscaleStartOnLogin'])),
      ]);
      const unlockAtComputer = fileVault?.trim() === 'true';
      return {
        runsLoggedOut: false,
        autoLogin: !unlockAtComputer && autoLoginUser?.trim() === user,
        unlockAtComputer,
        sleepsAfterMinutes: pmset === null ? null : parsePmsetSleep(pmset),
        tailscaleOpensAtLogin: tailscale.map((out) => (out === null ? null : parseDefaultsBool(out))).find((value) => value !== null) ?? null,
      };
    },
  };
}

export function linuxAway(run: CommandRunner, user: string = os.userInfo().username): HostAway {
  return {
    async facts(): Promise<AwayFacts> {
      const linger = await run('loginctl', ['show-user', user, '--property=Linger', '--value'], { timeoutMs: 3_000 }).catch(() => '');
      return { runsLoggedOut: linger.trim() === 'yes', autoLogin: false, unlockAtComputer: false, sleepsAfterMinutes: null, tailscaleOpensAtLogin: null };
    },
  };
}
