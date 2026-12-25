// Pushing a connection to a device that only shows a QR code
// (ADR 0049): a Mac with no host shows a QR code
// of a one-use HTTPS receiver on its tailnet name; a signed-in phone that
// scans it says hello there, the person types the comparison code the Mac
// shows, and only then does the phone ask its host for a pairing code
// (POST /connect-push/code, grantedBy `push`) and deliver it encrypted to
// the Mac. The host never sends anything anywhere: the phone does.
// Optional and removable as a whole: an extension
// (api/src/extensions/connect-push/), its routes under /api/connect-push,
// GET /meta listing CONNECT_PUSH_CAPABILITY while it is there. Off until
// the user turns it on.

import { APP_LINK_SCHEME, APP_LINK_SCHEMES } from './pairing.js';

export const CONNECT_PUSH_MODULE_ID = 'connect-push';
export const CONNECT_PUSH_CAPABILITY = 'connect_push';
export type ConnectPushCapability = typeof CONNECT_PUSH_CAPABILITY;

/** Its own error codes, as an optional module's (contract/errors.ts): a client that doesn't know one shows `message`. */
export const CONNECT_PUSH_ERROR_CODES = [
  // Pushing the connection is turned off on this host (the default).
  'connect_push_off',
  // A local-only account's login: it may not open a way in from elsewhere.
  'connect_push_local_only',
  // No address other devices reach this backend at (HESTIA_PUBLIC_URL).
  'connect_push_no_address',
  // Not a code this feature gave out.
  'connect_push_unknown_code',
] as const;
export type ConnectPushErrorCode = (typeof CONNECT_PUSH_ERROR_CODES)[number];

export function isConnectPushErrorCode(value: unknown): value is ConnectPushErrorCode {
  return typeof value === 'string' && (CONNECT_PUSH_ERROR_CODES as readonly string[]).includes(value);
}

/** GET and PUT /connect-push. */
export type ConnectPushSettings = {
  enabled: boolean;
  /** Where other devices reach this backend (HESTIA_PUBLIC_URL); null when none is set, and then no code can be given. */
  backendUrl: string | null;
};

/** POST /connect-push/code: a one-use pairing code for the device the phone is pushing to. Asking again ends the one before. */
export type ConnectPushCode = { code: string; backendUrl: string; expiresInMs: number };

/** POST /connect-push/code/status. */
export type ConnectPushStatus =
  | { status: 'pending'; expiresInMs: number }
  | { status: 'used'; usedAt: number; device: string | null }
  | { status: 'expired' };

// The QR code the receiving device shows (no secret in it: the comparison
// code is only on that device's screen):
//
//   hestia://receive?v=1&h=<MagicDNS name>&p=<port>&i=<receiveId>&k=<P-256 key>&n=<device name>
//
// The scheme names the receiving app's channel; a sending device reads both.

export type ReceiveLink = {
  /** The receiver's MagicDNS name (its TLS certificate's), e.g. comet.tail1234.ts.net. */
  host: string;
  port: number;
  /** 16 bytes, base64url. */
  receiveId: string;
  /** The receiver's one-time P-256 key, uncompressed (65 bytes), base64url. */
  publicKey: string;
  /** What the receiving device calls itself (one line, at most 80 characters); null when it gave none. */
  name: string | null;
  /** Its app's channel, from the scheme. */
  scheme: string;
};

export const RECEIVE_LINK_MAX_LENGTH = 512;
const HOST = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/;
const RECEIVE_ID = /^[A-Za-z0-9_-]{22}$/;
// 0x04 then 64 bytes: "B", then A–P (the 0x04 byte's last two bits are zero).
const PUBLIC_KEY = /^B[A-P][A-Za-z0-9_-]{85}$/;

export function receiveLink(link: Omit<ReceiveLink, 'scheme'>, scheme: string = APP_LINK_SCHEME): string {
  const query = new URLSearchParams({ v: '1', h: link.host, p: String(link.port), i: link.receiveId, k: link.publicKey });
  if (link.name) query.set('n', link.name);
  return `${scheme}://receive?${query.toString()}`;
}

function cleanName(text: string | null): string | null {
  if (!text) return null;
  const cleaned = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return cleaned || null;
}

/** A receive link read back; null for anything else. */
export function parseReceiveLink(text: string): ReceiveLink | null {
  const trimmed = text.trim();
  if (trimmed.length > RECEIVE_LINK_MAX_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const scheme = url.protocol.replace(/:$/, '');
  if (!APP_LINK_SCHEMES.includes(scheme)) return null;
  if (url.hostname !== 'receive' && url.pathname !== 'receive') return null;
  const query = url.searchParams;
  if (query.get('v') !== '1') return null;
  const host = (query.get('h') ?? '').toLowerCase();
  const port = Number(query.get('p'));
  const receiveId = query.get('i') ?? '';
  const publicKey = query.get('k') ?? '';
  if (!HOST.test(host) || !Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (!RECEIVE_ID.test(receiveId) || !PUBLIC_KEY.test(publicKey)) return null;
  return { host, port, receiveId, publicKey, name: cleanName(query.get('n')), scheme };
}
