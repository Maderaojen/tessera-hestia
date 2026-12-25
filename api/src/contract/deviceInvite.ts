// Sharing this computer's connection from a device that is already logged
// in: that device shows a QR code, another
// one scans it and pairs by the address like any `hestia connect` code.
// Optional and removable as a whole: it comes in as a built-in module
// (api/src/device-invite/), with its routes under /api/device-invite, and
// GET /meta lists DEVICE_INVITE_CAPABILITY while it is there. Off until
// the user turns it on.

import type { SshAuthorizeLink } from './sshAuthorize.js';

export const DEVICE_INVITE_MODULE_ID = 'device-invite';
export const DEVICE_INVITE_CAPABILITY = 'device_invite';
export type DeviceInviteCapability = typeof DEVICE_INVITE_CAPABILITY;

/** Its own error codes, as an optional module's (contract/errors.ts): a client that doesn't know one shows `message`. */
export const DEVICE_INVITE_ERROR_CODES = [
  // Sharing is turned off on this computer (the default).
  'device_invite_off',
  // A local-only account's login: it may not open a way in from elsewhere.
  'device_invite_local_only',
  // No address other devices reach this backend at (HESTIA_PUBLIC_URL), and no SSH half either.
  'device_invite_no_address',
  // Not a code this feature gave out.
  'device_invite_unknown_code',
] as const;
export type DeviceInviteErrorCode = (typeof DEVICE_INVITE_ERROR_CODES)[number];

export function isDeviceInviteErrorCode(value: unknown): value is DeviceInviteErrorCode {
  return typeof value === 'string' && (DEVICE_INVITE_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Why there is no SSH half (DeviceInviteCode.sshProblemCode), since
 * 2026-11-12; a client words it itself. A client that doesn't know a code
 * says there is no SSH way in without why.
 */
export const DEVICE_INVITE_SSH_PROBLEM_CODES = [
  // Never sent today (the host answers for the owner); listed as the shared check has it.
  'needs_terminal',
  // The backend runs as root: no key is added to root's account.
  'root',
  // sshd's AuthorizedKeysFile doesn't read ~/.ssh/authorized_keys.
  'other_keys_file',
  // Nothing answers SSH on this host (macOS: Remote Login may be off).
  'sshd_unreachable',
  // sshd isn't OpenSSH 7.7 or newer.
  'sshd_too_old',
  // No ed25519 or ECDSA host key to put in the code.
  'no_host_keys',
  // No address another device could reach sshd at.
  'no_address',
  // ~/.ssh or authorized_keys can't be written safely (owner, mode, a link…).
  'key_file',
  // Anything else; the host's log says what.
  'unexpected',
] as const;
export type DeviceInviteSshProblemCode = (typeof DEVICE_INVITE_SSH_PROBLEM_CODES)[number];

/** GET and PUT /device-invite. */
export type DeviceInviteSettings = {
  enabled: boolean;
  /** Where other devices reach this backend (HESTIA_PUBLIC_URL); null when none is set, and then no code can be given. */
  backendUrl: string | null;
};

/**
 * POST /device-invite/code's body. `ssh` (since 2026-11-11, connect-simplify.md
 * phase 4): the app understands a QR code with an SSH half and asks for
 * one; `addresses` and `sshPort` are where the inviting device itself
 * reaches sshd, when it came in over SSH. Without it the answer is as before.
 */
export type DeviceInviteCodeRequest = {
  device?: string;
  ssh?: { addresses?: string[]; sshPort?: number };
};

/**
 * POST /device-invite/code: a one-use pairing code for one more device. Asking again ends the one before.
 * `backendUrl` is null only when the request asked for `ssh` and the SSH half is there instead.
 * `ssh`: the one-time SSH half (asked for and possible), else null; `sshProblemCode`: why not, when asked for
 * (since 2026-11-12), and `sshProblem` the same in the host's words.
 * `code` is what status, cancel and revoke take whichever half the new device comes in by.
 */
export type DeviceInviteCode = {
  code: string;
  backendUrl: string | null;
  expiresInMs: number;
  ssh?: SshAuthorizeLink | null;
  /**
   * Text in the host's language, for apps older than sshProblemCode (none
   * shows it so far). Goes in contract v2: by then every app words the code.
   */
  sshProblem?: string;
  sshProblemCode?: DeviceInviteSshProblemCode;
};

/** POST /device-invite/code/status. */
export type DeviceInviteStatus =
  | { status: 'pending'; expiresInMs: number }
  | { status: 'used'; usedAt: number; device: string | null }
  | { status: 'expired' };
