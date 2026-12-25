import os from 'node:os';
import path from 'node:path';
import { PORT, SSH_FORWARD_PORT } from '../config.js';
import { upgradeHestiaLines, type ForwardMove, type KeyFiles, type LineOptions } from './authorizedKeys.js';
import { readSshdBanner, readSshdConfig, sshdPort, supportsPermitListen, type SshdBanner } from './sshdInfo.js';

// Once per start: the authorized_keys lines Hestia wrote earlier get what
// later lines carry (authorizedKeys.ts planUpgrade):
// - the forced command (NO_COMMAND; lines before 2026-11-12), so an app's
//   key that was only `restrict` can no longer run commands here;
// - listening closed (NO_LISTEN; lines before 2026-11-17), so it can't
//   listen on this computer's loopback either — only when the sshd
//   answering on sshd_config's port is known to read it (OpenSSH 7.8+): an
//   older one would refuse the whole line. One that doesn't answer now
//   leaves it for a later start;
// - the SSH listener's port beside this install's own (2026-11-17,
//   forwardMove.ts), so a device can move there; any sshd reads that.
// Only Hestia's own lines change, under the same lock and checks as
// `hestia ssh-authorize`; anything wrong is logged and the server starts
// anyway. Remove once no install predates both.

export type UpgradeOnStartDeps = {
  files: KeyFiles;
  uid: number;
  sshdConfigPath: string;
  banner: (port: number) => Promise<SshdBanner>;
  log: (message: string) => void;
  warn: (message: string, error: unknown) => void;
  /** This install's port and its SSH listener's (forwardMove.ts); absent: no move. */
  move?: ForwardMove | null;
};

function hostDeps(): UpgradeOnStartDeps {
  const user = os.userInfo();
  return {
    files: { sshDir: path.join(user.homedir, '.ssh'), uid: user.uid },
    uid: user.uid,
    sshdConfigPath: '/etc/ssh/sshd_config',
    banner: (port) => readSshdBanner(port),
    log: (message) => console.log(message),
    warn: (message, error) => console.warn(message, error),
    move: { from: PORT, to: SSH_FORWARD_PORT },
  };
}

/** Upgrades this user's lines; how many changed (0 too when something went wrong, which is logged). */
export async function addNoCommandToOldLines(deps: UpgradeOnStartDeps = hostDeps()): Promise<number> {
  if (deps.uid === 0) return 0;
  try {
    const port = sshdPort(await readSshdConfig(deps.sshdConfigPath).catch(() => null));
    const line: LineOptions = { noListen: supportsPermitListen(await deps.banner(port)) };
    const changed = await upgradeHestiaLines(deps.files, line, { move: deps.move ?? null });
    if (changed) deps.log(`[ssh-access] ${changed} authorized_keys line(s) written by Hestia updated (no commands${line.noListen ? ', no listening' : ''}${deps.move ? `, the SSH listener's port ${deps.move.to}` : ''})`);
    return changed;
  } catch (error) {
    deps.warn('[ssh-access] could not update the authorized_keys lines written by Hestia', error);
    return 0;
  }
}
