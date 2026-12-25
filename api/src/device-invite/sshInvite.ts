import { openAuthorizeSession, sshPreflight, type AuthorizeSession, type SshProblem, type SshReady } from '../ssh-access/authorize.js';
import { hostSshDeps } from '../ssh-access/hostSshDeps.js';

// 讓新裝置登入 over SSH (docs/specs/connect-simplify.md phase 4): the QR code
// a signed-in device shows carries a one-time way in over SSH too, the one
// `hestia ssh-authorize` opens, so a new device without Tailscale — and a
// host that takes no passwords — still gets in. The owner confirmed
// themselves (Face ID or the passcode) before the code was shown, so the
// key the new device sends is taken without asking again here; as with
// the command, only one key, only within the code's few minutes, and its
// line in authorized_keys can only reach this Hestia.

/** Where the new device should reach sshd: the inviting device's own way in, when it came over SSH. */
export type SshInviteHint = { addresses: string[]; sshPort: number | null };

/** The session, or why there is none (a code; the router says it for older apps). */
export type OpenedSshInvite = AuthorizeSession | { problem: SshProblem };

/**
 * Opens it: the same checks as the command first (sshd answering and new
 * enough, host keys, a key file it can write), then the one-time line and
 * the listener. `issue` gives the new device's pairing code once its key is in.
 */
export async function openSshInvite(hint: SshInviteHint, timeoutS: number, issue: () => string): Promise<OpenedSshInvite> {
  const deps = {
    ...hostSshDeps(),
    // No terminal: nobody to ask, and nothing to ask — the owner confirmed on the inviting device.
    interactive: true,
    confirm: async () => true,
    issuePairingCode: async () => issue(),
    onInterrupt: () => () => {},
  };
  const pre = await sshPreflight({ addresses: [], sshPort: null }, deps);
  if (!pre.ok) return { problem: pre.problem };
  return openAuthorizeSession(reachedFromOutside(pre.ready, hint), timeoutS, deps);
}

/**
 * The inviting device's own way in goes first: where it reached this
 * machine (a router forwarding 2222 to this machine's 22, say) is likely
 * where the new device will, too. On sshd's own port it joins the
 * addresses; on another, it goes with its port — and the machine's own
 * addresses (local network, Tailscale, the saved way in) stay as they are,
 * for a device somewhere else.
 */
export function reachedFromOutside(ready: SshReady, hint: SshInviteHint): SshReady {
  if (hint.addresses.length === 0) return ready;
  const port = hint.sshPort ?? ready.sshPort;
  const known = (host: string) => (each: string) => each.toLowerCase() === host.toLowerCase();
  if (port === ready.sshPort) {
    return { ...ready, addresses: [...hint.addresses, ...ready.addresses.filter((each) => !hint.addresses.some((h) => known(h)(each)))] };
  }
  const theirs = hint.addresses.map((host) => ({ host, port }));
  const rest = ready.addressesWithPort.filter((each) => !theirs.some((t) => t.host.toLowerCase() === each.host.toLowerCase() && t.port === each.port));
  return { ...ready, addressesWithPort: [...theirs, ...rest] };
}
