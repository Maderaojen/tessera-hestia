/**
 * 遠端控制 (capability remote_control; docs/plans/connect-tightening.md
 * 第 2 階段): the host's one switch for whether devices other than itself
 * may control it, and what the page about it shows. GET /remote-control
 * answers it, PUT /remote-control changes it.
 *
 * While it is off, the host answers 403 `remote_control_off` to every
 * request from the tailnet and to every request made with a remote login
 * (LoginScope 'remote'), whichever way it came — /auth/status too, so a
 * device can tell "the host is there but turned me away" from "can't
 * reach it". A login keeps its scope from the pairing it came from:
 * `hestia web` and the Mac app's own pairing on this computer are
 * 'local'; `hestia connect`, 加一台裝置 and a password are 'remote'.
 * A login saved before scopes existed counts as 'remote'.
 */

import type { ErrorCode } from './errors.js';

export const REMOTE_CONTROL_VERSION = 1;

/** What a host answers (403, with this code) when it turns a device away as a whole, not one request. */
export const HOST_REFUSAL_CODES = ['remote_control_off'] as const satisfies readonly ErrorCode[];
export type HostRefusalCode = (typeof HOST_REFUSAL_CODES)[number];

/** The host refusal an answer is (its status and code), or null for any other answer. */
export function hostRefusalOf(status: number, code: string | null | undefined): HostRefusalCode | null {
  return status === 403 && (HOST_REFUSAL_CODES as readonly string[]).includes(code ?? '') ? (code as HostRefusalCode) : null;
}

/** What a login may do while remote control is off: 'local' always works, 'remote' only while it is on. */
export const LOGIN_SCOPES = ['local', 'remote'] as const;
export type LoginScope = (typeof LOGIN_SCOPES)[number];

/**
 * The way a request came in: this computer itself, an app's SSH forward
 * ('ssh', 2026-11-17: the SSH listener), the
 * tailnet (tailscale serve), or some other relay. A value added without a
 * new version: a reader that doesn't know one takes it as "not this
 * computer" (web remoteControlText.ts cutsThisDeviceOff), which it is.
 */
export type ReachedBy = 'thisComputer' | 'ssh' | 'tailnet' | 'other';

/** A way other devices can reach this host, as 能從哪裡連 lists it. */
export const REMOTE_WAYS = ['tailscale', 'lan', 'internet'] as const;
export type RemoteWay = (typeof REMOTE_WAYS)[number];

/**
 * Why a way doesn't work yet, the host's own finding:
 * - tailscale_missing: no Tailscale on this computer; tailscale_off: it is
 *   there but not running or signed in; tailscale_unused: it runs, but
 *   neither `tailscale serve` nor SSH brings a device here.
 * - ssh_off: SSH doesn't answer and it is a setting (macOS 遠端登入);
 *   ssh_missing: SSH doesn't answer.
 * - no_address: no address from outside saved (`hestia connect --outside`).
 */
export const REMOTE_WAY_MISSING = ['tailscale_missing', 'tailscale_off', 'tailscale_unused', 'ssh_off', 'ssh_missing', 'no_address'] as const;
export type RemoteWayMissing = (typeof REMOTE_WAY_MISSING)[number];

export type RemoteWayState = { way: RemoteWay; ready: boolean; missing: RemoteWayMissing | null };

/** A device paired with a remote login, as 已配對的裝置 lists it. Removed with DELETE /auth/sessions/:id. */
export type PairedDevice = {
  /** The login's id (LoginSession.id). */
  id: string;
  /** What the device called itself; null for a login from before names were kept. */
  device: string | null;
  createdAt: number;
  lastUsedAt: number;
  /** The device reading this list. */
  current: boolean;
  /** Which paired device added it (加一台裝置 on another device), by its name then; absent when it was paired here. */
  addedBy?: { device: string | null; at: number };
};

/**
 * 什麼時候連不到: what keeps other devices from this host while nobody is at
 * it, the host's own finding (remote-control/away.ts). Nothing here is
 * promised to keep working: it says when it doesn't (the user, 2026-11-16:
 * 「先不承諾。安裝上（或是配對上）明確說明」).
 */
export type RemoteAway = {
  /** Which system's words say it (where to change a setting). */
  platform: 'macos' | 'linux';
  /** Once its user logs out: Hestia keeps running, or stops until the next login. */
  afterLogout: 'keeps' | 'stops';
  /** After a restart: back by itself, once someone logs in, or once someone logs in at the computer itself (FileVault). */
  afterRestart: 'starts' | 'login' | 'loginAtComputer';
  /** Minutes idle before it sleeps, unreachable while asleep; null when it doesn't. */
  sleepsAfterMinutes: number | null;
  /** False: the Tailscale app doesn't open at login, so after one Tailscale is off until someone opens it. Null: nothing to say. */
  tailscaleOpensAtLogin: boolean | null;
};

/** Whether a RemoteAway has anything to say: some time other devices can't reach the host. */
export function awayHasLimits(away: RemoteAway): boolean {
  return away.afterLogout === 'stops' || away.afterRestart !== 'starts' || away.sleepsAfterMinutes !== null || away.tailscaleOpensAtLogin === false;
}

export type RemoteControlResponse = {
  version: typeof REMOTE_CONTROL_VERSION;
  on: boolean;
  /** Tailscale first; the others only matter without it. */
  ways: RemoteWayState[];
  /** The remote logins, newest first (local ones always work and are not listed). */
  devices: PairedDevice[];
  /** How the request that read this came in. */
  reachedBy: ReachedBy;
  /** The scope of the login that read this; null for the local tool. Turning off cuts a 'remote' one off too. */
  scope: LoginScope | null;
  /** 什麼時候連不到; null when the host can't tell, absent from a host before it. */
  away?: RemoteAway | null;
};

/** PUT /remote-control. */
export type RemoteControlUpdate = { on: boolean };
