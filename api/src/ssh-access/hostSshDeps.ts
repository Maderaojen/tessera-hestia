import os from 'node:os';
import path from 'node:path';
import { appLinkScheme, COMMAND_NAME, PORT, SSH_FORWARD_PORT, SSH_OUTSIDE_PATH } from '../config.js';
import { sshForwardListening } from '../ssh-forward/listener.js';
import { hostPlatform } from '../host-platform/index.js';
import type { SshHostDeps } from './authorize.js';
import { localAddresses, readSshdBanner } from './sshdInfo.js';
import { readOutsideAddress } from './outsideAddress.js';

// Authorizing's world on this machine (authorize.ts SshHostDeps): this
// account, its sshd, its addresses. Shared by the `hestia ssh-authorize`／
// `hestia connect` commands (which add the terminal: the question, Ctrl-C)
// and the API's 讓新裝置登入 (device-invite, which answers for a device the
// owner already confirmed; docs/specs/connect-simplify.md phase 4).

export function hostSshDeps(): SshHostDeps {
  const user = os.userInfo();
  return {
    uid: process.getuid?.() ?? user.uid,
    username: user.username,
    home: user.homedir,
    files: { sshDir: path.join(user.homedir, '.ssh'), uid: user.uid },
    hestiaPort: PORT,
    // Only once it listens: a link or an answer never names a port nobody answers on.
    forwardPort: () => (sshForwardListening() === SSH_FORWARD_PORT ? SSH_FORWARD_PORT : null),
    listenerPort: SSH_FORWARD_PORT,
    commandName: COMMAND_NAME,
    scheme: appLinkScheme(process.env),
    remoteLoginSetting: hostPlatform().sshd.remoteLoginSetting,
    sshdConfigPath: '/etc/ssh/sshd_config',
    hostKeyDir: '/etc/ssh',
    now: () => new Date(),
    banner: (port) => readSshdBanner(port),
    // Asked of the Tailscale install.sh set up (on Linux possibly this
    // user's own tailscaled on its own socket), not whatever is on the PATH.
    tailscaleStatus: () => hostPlatform().software.tailscaleStatus(),
    localAddresses: () => localAddresses(),
    outsideAddress: () => readOutsideAddress(SSH_OUTSIDE_PATH),
  };
}
