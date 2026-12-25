import { randomBytes } from 'node:crypto';
import { PAIRING_CODE_TTL_MS } from '../config.js';
import type { PairingCodeStatus } from '../contract/pairing.js';
import type { LoginScope } from '../contract/remoteControl.js';
import { digest } from './digest.js';
import type { LoginGrant } from './types.js';

// Pairing: how a phone logs in by scanning a QR code instead of typing the
// password. `hestia pair` on this machine asks for a code (only a
// direct local request with the local tool token can: see routes/auth.ts)
// and shows it inside the pairing link; the phone trades it once for a
// normal login token of the main account. A code is 128 random bits, good
// for PAIRING_CODE_TTL_MS and one use; guessing is also throttled by the
// login lockout. It travels in the link's #fragment, which browsers never
// send to a server, so it stays out of the frontend host's logs.
//
// `hestia pair` then waits on it (pairingStatus): once a phone has used
// it, the terminal says which device and when, so a QR code someone else
// got to first doesn't go unnoticed — and can take that login back
// (revokePairing). A used code is remembered for PAIRING_RECORD_MS for
// that, by its digest, with the digest of the login it became.
//
// Only the codes: turning one into a login, and taking that login back, is
// index.ts's (redeemPairingCode, revokePairing).
type PairingEntry = {
  expiresAt: number;
  // The scope of the login it becomes, fixed when it is given out.
  scope: LoginScope;
  used?: { at: number; device: string | null; session: string };
  // Who let the device in, when a signed-in one did (LoginGrant).
  grant?: LoginGrant;
};
const pairingCodes = new Map<string, PairingEntry>();
const PAIRING_RECORD_MS = 60 * 60_000;

function sweepPairingCodes(now: number): void {
  for (const [key, entry] of pairingCodes) {
    if ((entry.used ? entry.used.at + PAIRING_RECORD_MS : entry.expiresAt) <= now) pairingCodes.delete(key);
  }
}

// `grantedBy`: the signed-in device behind the code (granterForRequest),
// when it isn't `hestia pair`'s; the login the code becomes remembers it.
export type PairingGrant = Omit<LoginGrant, 'at'>;

// `scope`: the login it becomes (SessionEntry): 'remote' unless the one
// asking says the device is this computer (`hestia web`, the Mac app's own
// pairing; routes/auth.ts).
export function issuePairingCode(grantedBy?: PairingGrant, scope: LoginScope = 'remote'): string {
  const now = Date.now();
  sweepPairingCodes(now);
  const code = randomBytes(16).toString('base64url');
  pairingCodes.set(digest(code), { expiresAt: now + PAIRING_CODE_TTL_MS, scope, ...(grantedBy ? { grant: { ...grantedBy, at: now } } : {}) });
  return code;
}

/** The code's entry while it can still be used; null when wrong, used or expired. */
export function usablePairingCode(code: string, now: number): Readonly<PairingEntry> | null {
  const entry = pairingCodes.get(digest(code));
  if (!entry || entry.used || entry.expiresAt <= now) {
    // Wrong, used or expired: nothing more to remember about it.
    if (entry && !entry.used) pairingCodes.delete(digest(code));
    return null;
  }
  return entry;
}

/** The code became the login `session` (its digest); told on when another device gave it out. */
export function markPairingCodeUsed(code: string, used: NonNullable<PairingEntry['used']>): void {
  const entry = pairingCodes.get(digest(code));
  if (!entry) return;
  entry.used = used;
  if (entry.grant) announceAdded({ device: used.device, by: entry.grant.device });
}

/** The login (its digest) a used code became, while it is remembered. */
export function loginOfPairingCode(code: string): string | null {
  return pairingCodes.get(digest(code))?.used?.session ?? null;
}

/** The codes these logins (their digests) gave out that nobody used yet stop working. */
export function dropCodesGivenOutBy(sessions: ReadonlySet<string>): void {
  for (const [code, entry] of pairingCodes) if (!entry.used && entry.grant && sessions.has(entry.grant.session)) pairingCodes.delete(code);
}

// A paired device added another one (加一台裝置 on it, or its 允許／傳送):
// told to whoever listens (remote-control/'s notice on this computer).
const addedListeners = new Set<(added: { device: string | null; by: string | null }) => void>();

/** Calls `listener` each time a code another device gave out is used; returns the way to stop. */
export function onDeviceAddedByAnother(listener: (added: { device: string | null; by: string | null }) => void): () => void {
  addedListeners.add(listener);
  return () => addedListeners.delete(listener);
}

function announceAdded(added: { device: string | null; by: string | null }): void {
  for (const listener of addedListeners) {
    try {
      listener(added);
    } catch (err) {
      console.warn('[auth] a device-added listener failed', err);
    }
  }
}

/** contract/pairing.ts's PairingCodeStatus, as POST /auth/pairing-code/status answers it. */
export type PairingStatus = PairingCodeStatus;

// Unknown codes read as expired: nothing tells them apart from one swept.
export function pairingStatus(code: string): PairingStatus {
  const now = Date.now();
  sweepPairingCodes(now);
  const entry = pairingCodes.get(digest(code));
  if (entry?.used) return { status: 'used', usedAt: entry.used.at, device: entry.used.device };
  if (entry && entry.expiresAt > now) return { status: 'pending', expiresInMs: entry.expiresAt - now };
  return { status: 'expired' };
}

// Takes back a code nobody has used yet (hestia connect: the QR's code once
// the phone came in over SSH instead, or the command ends early). A used
// code is left alone: ending the login it became is revokePairing's. True
// when there was an unused one to take back.
export function cancelPairingCode(code: string): boolean {
  const key = digest(code);
  const entry = pairingCodes.get(key);
  if (!entry || entry.used) return false;
  pairingCodes.delete(key);
  return true;
}
