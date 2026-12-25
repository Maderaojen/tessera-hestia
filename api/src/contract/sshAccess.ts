import type { SshEndpoint } from './sshAuthorize.js';

// POST /api/ssh-access/key-check, before any login: whether a key the app signs in to this computer with can run
// commands here — its line in the user's ~/.ssh/authorized_keys has no
// forced command (`restrict` alone doesn't stop commands). The app won't
// use such a key and says why. null: the key isn't in that file (sshd may
// read another one), so this can't tell. The answer says nothing secret:
// the caller sends a public key and learns only this about it.
export type SshKeyCheckRequest = { publicKey: string };
export type SshKeyCheck = { runsCommands: boolean | null };

/**
 * 連線方式 › 加上 (capability ssh_device_key; docs/plans/connect-tightening.md
 * 第 4 階段): a device already paired over another way (Tailscale) gets an
 * SSH way to the same host without a QR code, a y or comparing a
 * fingerprint — what it needs comes over the login it already has.
 *
 * POST /ssh-access/device-key: a remote login, while remote control is on,
 * sends its device's public key; the host writes the restricted line (only
 * a forward to this install's port; docs/specs/ssh-servers.md §3.3) and
 * answers where and how to reach its sshd, with its host keys whole. The
 * line is tied to the login: removing that device (已配對的裝置, or the
 * device signing out) takes it back, and so does DELETE /ssh-access/device-key.
 * GET /ssh-access/device: what the 連線方式 page needs before adding.
 * PUT /ssh-access/outside: the way in from outside, the same file
 * `hestia connect --outside` writes.
 */
export const SSH_DEVICE_KEY_VERSION = 1;

export type SshDeviceKeyRequest = { publicKey: string; label?: string };

/** A host key as the device pins it. */
export type SshHostPublicKey = { algorithm: string; publicKey: string; fingerprint: string };

export type SshDeviceKeyResponse = {
  version: typeof SSH_DEVICE_KEY_VERSION;
  /** added: a new line; merged: this port joined the key's Hestia line, or it was there. */
  result: 'added' | 'merged';
  username: string;
  sshPort: number;
  /** ed25519 first. */
  hostKeys: SshHostPublicKey[];
  /** On sshPort: the local network's first, Tailscale's, then the rest. */
  addresses: string[];
  /** The way in from outside, saved on this host; null: none. */
  outside: SshEndpoint | null;
  /** This install's API port: the forward's other end for an app that doesn't know forwardPort. */
  hestiaPort: number;
  /**
   * The SSH listener's port (2026-11-17, docs/specs/ssh-servers.md §3.3 經
   * SSH 轉送的請求): the forward's other end, so the host tells this device
   * apart from itself. Absent from an older host, or while it has none.
   */
  forwardPort?: number;
  /** Whether sshd lets a password in too; null when the host can't tell. */
  passwordAuth: boolean | null;
};

export type SshAccessInfo = {
  version: typeof SSH_DEVICE_KEY_VERSION;
  outside: SshEndpoint | null;
  passwordAuth: boolean | null;
  /** As in SshDeviceKeyResponse: where an app already set up moves its SSH way to (absent: stay). */
  forwardPort?: number;
};

/**
 * POST /ssh-access/forward-used (2026-11-17): a device, through its SSH way
 * on the SSH listener, says which key it signs in with; the host takes the
 * API's own port off that key's line (only a line Hestia wrote, only once
 * it allows the listener's port). Sent from anywhere else it changes
 * nothing ('not_forwarded'): only a request on the listener shows that the
 * device has moved. Narrowing never lets anyone in anywhere new.
 */
export type SshForwardUsed = { publicKey: string };
export type SshForwardUsedResult = 'narrowed' | 'already' | 'not_ready' | 'absent' | 'not_ours' | 'not_forwarded';
export type SshForwardUsedResponse = { result: SshForwardUsedResult };

/** PUT /ssh-access/outside: `host`, `host:port` or `[v6]:port`; null forgets it. */
export type SshOutsideUpdate = { address: string | null };
export type SshOutsideResponse = { outside: SshEndpoint | null };

/**
 * DELETE /ssh-access/device-key: this login's lines taken back, and the
 * device's own key's when it is sent (a way added by a QR code has no
 * record); how many changed. Only lines Hestia wrote, only this install's port.
 */
export type SshDeviceKeyRemove = { publicKey?: string };
export type SshDeviceKeyRemoved = { removed: number };

/**
 * Why SSH can't be added (409 `ssh_unavailable`, its `reason` param): SSH
 * is off and it is a setting (macOS 遠端登入), it doesn't answer, or
 * something only the terminal can sort out (`hestia connect --no-url` says
 * what).
 */
export type SshUnavailableReason = 'ssh_off' | 'ssh_missing' | 'other';
