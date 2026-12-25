// Approving a device's sign-in from a device that is already signed in: a device without a camera (the
// desktop app) asks this host for a sign-in without logging in, shows a QR
// code (and link) of that request, and a signed-in phone that scans it or Mac that opens it allows it; the
// device then gets a one-use pairing code and pairs like any other.
// Optional and removable as a whole: a built-in module
// (api/src/extensions/device-approval/), its routes under /api/device-approval, GET
// /meta listing DEVICE_APPROVAL_CAPABILITY while it is there. Off until
// the user turns it on, on its own switch (not device-invite's).

import { APP_LINK_SCHEME, APP_LINK_SCHEMES } from './pairing.js';

export const DEVICE_APPROVAL_MODULE_ID = 'device-approval';
export const DEVICE_APPROVAL_CAPABILITY = 'device_approval';
export type DeviceApprovalCapability = typeof DEVICE_APPROVAL_CAPABILITY;

/** Its own error codes, as an optional module's (contract/errors.ts): a client that doesn't know one shows `message`. */
export const DEVICE_APPROVAL_ERROR_CODES = [
  // Approving other devices is turned off on this host (the default). Only the
  // signed-in routes say so; the open ones answer as an unknown path does.
  'device_approval_off',
  // A local-only account's login: it may not open a way in from elsewhere.
  'device_approval_local_only',
  // No such request, or no longer one that can be acted on.
  'device_approval_unknown',
  // Allowed or declined already.
  'device_approval_decided',
  // Too many requests at once or lately.
  'device_approval_busy',
] as const;
export type DeviceApprovalErrorCode = (typeof DEVICE_APPROVAL_ERROR_CODES)[number];

export function isDeviceApprovalErrorCode(value: unknown): value is DeviceApprovalErrorCode {
  return typeof value === 'string' && (DEVICE_APPROVAL_ERROR_CODES as readonly string[]).includes(value);
}

/** GET and PUT /device-approval. */
export type DeviceApprovalSettings = { enabled: boolean };

/** POST /device-approval/approve's body: `device` is the approving device's name, used only when its login has none. */
export type DeviceApprovalApproveBody = { requestId: string; device?: string };

/** POST /device-approval/requests (no login): what the asking device keeps. `secret` never leaves it. */
export type DeviceApprovalRequestCreated = { requestId: string; secret: string; expiresInMs: number; pollMs: number };

/** POST /device-approval/requests/status (no login; requestId + secret). `code` is given once. */
export type DeviceApprovalRequestStatus =
  | { status: 'pending'; expiresInMs: number }
  | { status: 'approved'; code: string; expiresInMs: number }
  | { status: 'done' }
  | { status: 'denied' }
  | { status: 'expired' };

/** The platform the request came from, read from its User-Agent by the host (not what the device calls itself). */
export const DEVICE_APPROVAL_PLATFORMS = ['mac', 'windows', 'linux', 'iphone', 'ipad', 'android', 'unknown'] as const;
export type DeviceApprovalPlatform = (typeof DEVICE_APPROVAL_PLATFORMS)[number];

/** POST /device-approval/lookup (signed in): what the approving device shows before allowing. */
export type DeviceApprovalRequestInfo = {
  /** What the device calls itself (one printable line, at most 80 characters). */
  device: string | null;
  platform: DeviceApprovalPlatform;
  /** When it asked (ms since the epoch). */
  createdAt: number;
  expiresInMs: number;
  /** The address it came from as the relay saw it (a tailnet address behind tailscale serve). */
  source: string;
};

/** POST /device-approval/status (signed in): what became of a request this device allowed. */
export type DeviceApprovalOutcome =
  | { status: 'pending'; expiresInMs: number }
  | { status: 'approved' }
  | { status: 'used'; usedAt: number; device: string | null }
  | { status: 'denied' }
  | { status: 'expired' };

// The QR code the asking device shows: the host's address and the request,
// no secret (whoever photographs it can only allow it; the code still goes
// to the device holding the secret only).
//
//   hestia://approve?url=<backend>&r=<requestId>
//
// The scheme names the asking app's channel; an approving device reads both.

export type ApprovalLink = { backendUrl: string; requestId: string };

export function approvalLink(backendUrl: string, requestId: string, scheme: string = APP_LINK_SCHEME): string {
  const query = new URLSearchParams({ url: backendUrl, r: requestId });
  return `${scheme}://approve?${query.toString()}`;
}

const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** An approval link read back; null for anything else. */
export function parseApprovalLink(text: string): ApprovalLink | null {
  const trimmed = text.trim();
  if (trimmed.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!APP_LINK_SCHEMES.some((scheme) => url.protocol === `${scheme}:`)) return null;
  if (url.hostname !== 'approve' && url.pathname !== 'approve') return null;
  const backendUrl = url.searchParams.get('url');
  const requestId = url.searchParams.get('r');
  if (!backendUrl || !requestId || !REQUEST_ID.test(requestId)) return null;
  return { backendUrl, requestId };
}

// While approving is off on the host, the asking device can't make a
// request (the open routes step aside, so nothing tells anyone the feature
// is there), so it shows this instead: the host's address alone. A
// signed-in device that scans it offers to turn approving on there, after
// a fresh verification (REQUESTS 掃描核准登入時，如果那台主機還沒打開核准，
// 可以在確認畫面直接打開); the asking device, trying again meanwhile, then
// gets its request and shows that request's own QR code.
//
//   hestia://approve?url=<backend>

export type ApprovalSetupLink = { backendUrl: string };

export function approvalSetupLink(backendUrl: string, scheme: string = APP_LINK_SCHEME): string {
  return `${scheme}://approve?${new URLSearchParams({ url: backendUrl }).toString()}`;
}

/** A setup link read back (an approval link without a request); null for anything else, a request's own link included. */
export function parseApprovalSetupLink(text: string): ApprovalSetupLink | null {
  const trimmed = text.trim();
  if (trimmed.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!APP_LINK_SCHEMES.some((scheme) => url.protocol === `${scheme}:`)) return null;
  if (url.hostname !== 'approve' && url.pathname !== 'approve') return null;
  const backendUrl = url.searchParams.get('url');
  if (!backendUrl || url.searchParams.has('r')) return null;
  return { backendUrl };
}
