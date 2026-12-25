import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { deviceUnlockMessage, HOST_FILE_UNLOCK_ALGORITHMS } from '../../../contract/hostFileUnlock.js';

// Checking what a device sends to unlock (「契約」): a device key's ECDSA P-256 signature over
// deviceUnlockMessage(challenge), and a passkey's WebAuthn assertion
// (§7.2 of the WebAuthn spec, the parts that matter without attestation).
// Pure functions over bytes: no store, no clock. Node's crypto only.

const B64URL = /^[A-Za-z0-9_-]*$/;

/** base64url to bytes; null when it isn't base64url or is empty. */
export function fromBase64Url(value: unknown, maxBytes = 16 * 1024): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil((maxBytes * 4) / 3) + 4 || !B64URL.test(value)) return null;
  return Buffer.from(value, 'base64url');
}

/** A public key in SPKI DER (base64url), or null when it isn't one Node can read. */
export function publicKeyFrom(spki: unknown): KeyObject | null {
  const der = fromBase64Url(spki, 4096);
  if (!der) return null;
  try {
    return createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** A device key: an EC P-256 public key. */
export function isDeviceKey(key: KeyObject): boolean {
  return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
}

/** Whether `signature` (DER, base64url) is the device key's over the challenge's message. */
export function verifyDeviceSignature(key: KeyObject, challenge: string, signature: unknown): boolean {
  const bytes = fromBase64Url(signature, 256);
  if (!bytes || !isDeviceKey(key)) return false;
  try {
    return verify('sha256', Buffer.from(deviceUnlockMessage(challenge), 'utf8'), { key, dsaEncoding: 'der' }, bytes);
  } catch {
    return false;
  }
}

/** Whether a WebAuthn key (SPKI) matches its COSE algorithm. */
export function keyFitsAlgorithm(key: KeyObject, algorithm: number): boolean {
  if (!(HOST_FILE_UNLOCK_ALGORITHMS as readonly number[]).includes(algorithm)) return false;
  if (algorithm === -7) return isDeviceKey(key);
  if (algorithm === -257) return key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
  return key.asymmetricKeyType === 'ed25519';
}

export type ClientData = { type: string; challenge: string; origin: string };

/** clientDataJSON (base64url of its bytes), its three fields that matter; null when it isn't that. */
export function parseClientData(encoded: unknown): ClientData | null {
  const bytes = fromBase64Url(encoded, 4096);
  if (!bytes) return null;
  try {
    const value = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    const { type, challenge, origin } = value;
    if (typeof type !== 'string' || typeof challenge !== 'string' || typeof origin !== 'string') return null;
    return { type, challenge, origin };
  } catch {
    return null;
  }
}

/** An origin a passkey may belong to: https, or http on localhost (a dev server). Its RP ID is its host name. */
export function rpIdOfOrigin(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.protocol === 'https:') return url.hostname;
  if (url.protocol === 'http:' && url.hostname === 'localhost') return url.hostname;
  return null;
}

export type PasskeyRecord = { publicKey: KeyObject; algorithm: number; rpId: string; origin: string; signCount: number };
export type PasskeyAssertion = { authenticatorData: unknown; clientDataJSON: unknown; signature: unknown };

/**
 * A passkey's assertion for `challenge`: the new sign count when it holds,
 * else null. Checked: the client data says webauthn.get, this challenge and
 * the origin it was set up at; the authenticator data's RP ID hash is that
 * origin's RP ID's, with the user present and verified (UP, UV); the
 * signature over authenticatorData ‖ SHA-256(clientDataJSON); and a sign
 * count that went up (or a passkey that keeps none: 0 and 0).
 */
export function verifyPasskeyAssertion(record: PasskeyRecord, challenge: string, assertion: PasskeyAssertion): number | null {
  const clientBytes = fromBase64Url(assertion.clientDataJSON, 4096);
  const client = parseClientData(assertion.clientDataJSON);
  const authData = fromBase64Url(assertion.authenticatorData, 4096);
  const signature = fromBase64Url(assertion.signature, 1024);
  if (!clientBytes || !client || !authData || !signature || authData.length < 37) return null;
  if (client.type !== 'webauthn.get' || client.challenge !== challenge || client.origin !== record.origin) return null;
  const rpIdHash = createHash('sha256').update(record.rpId, 'utf8').digest();
  if (!authData.subarray(0, 32).equals(rpIdHash)) return null;
  const flags = authData[32];
  const USER_PRESENT = 0x01;
  const USER_VERIFIED = 0x04;
  if ((flags & USER_PRESENT) === 0 || (flags & USER_VERIFIED) === 0) return null;
  const signCount = authData.readUInt32BE(33);
  if ((signCount !== 0 || record.signCount !== 0) && signCount <= record.signCount) return null;
  const signed = Buffer.concat([authData, createHash('sha256').update(clientBytes).digest()]);
  try {
    const ok = record.algorithm === -8
      ? verify(null, signed, record.publicKey, signature)
      : verify('sha256', signed, record.algorithm === -7 ? { key: record.publicKey, dsaEncoding: 'der' } : record.publicKey, signature);
    return ok ? signCount : null;
  } catch {
    return null;
  }
}
