import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  DeviceApprovalOutcome, DeviceApprovalPlatform, DeviceApprovalRequestInfo, DeviceApprovalRequestStatus,
} from '../../contract/deviceApproval.js';

// The sign-in requests a device without a camera makes,
// in memory only (a restart forgets them: they last minutes).
//
// - A request is a 128-bit id (in the QR code) and a 256-bit secret (only
//   the asking device has it; kept as its SHA-256).
// - Limits: one open request per source (a new one replaces it), at most
//   MAX_OPEN open at once, at most MAX_PER_WINDOW made per WINDOW_MS, of
//   which one source makes at most MAX_PER_SOURCE: asking over and over
//   from one place uses up its own share, never everyone's (a refused one
//   isn't counted).
// - Allowed: a one-use pairing code (auth/pairing.ts's issuePairingCode) is bound
//   to it and handed once, to the secret's holder, who pairs with it — so
//   "who used it" and taking that login back are the pairing code's.
// - Kept for RECORD_MS after it is made, so a status asked late still has
//   an answer and the phone can still take the login back.

export const REQUEST_TTL_MS = 3 * 60_000;
export const MAX_OPEN = 3;
export const MAX_PER_WINDOW = 20;
export const MAX_PER_SOURCE = 5;
export const WINDOW_MS = 10 * 60_000;
export const RECORD_MS = 60 * 60_000;
export const POLL_MS = 2000;

/** The signed-in device allowing a request (auth/index.ts's granterForRequest). */
export type Approver = { session: string; device: string | null };

export type PairingCodes = {
  /** The approver goes with the code to the login it becomes (the login list's 由 … 核准). */
  issue(grantedBy?: { kind: 'approval'; session: string; device: string | null }): string;
  status(code: string): { status: 'pending'; expiresInMs: number } | { status: 'used'; usedAt: number; device: string | null } | { status: 'expired' };
  cancel(code: string): boolean;
  revoke(code: string): boolean;
};

type Entry = {
  id: string;
  secret: Buffer;
  device: string | null;
  platform: DeviceApprovalPlatform;
  source: string;
  createdAt: number;
  expiresAt: number;
  state: 'pending' | 'approved' | 'denied' | 'cancelled';
  code: string | null;
  delivered: boolean;
};

const digest = (text: string) => createHash('sha256').update(text).digest();

/** What a device may call itself: printable, one line, short (as auth/index.ts's cleanDevice). */
export function cleanDevice(device: unknown): string | null {
  if (typeof device !== 'string') return null;
  const text = device.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return text || null;
}

/** The platform a User-Agent names; the host's own reading, not the device's word. */
export function platformOf(userAgent: string | undefined): DeviceApprovalPlatform {
  const agent = userAgent ?? '';
  if (/iPad/.test(agent)) return 'ipad';
  if (/iPhone/.test(agent)) return 'iphone';
  if (/Android/.test(agent)) return 'android';
  if (/Macintosh|Mac OS X/.test(agent)) return 'mac';
  if (/Windows/.test(agent)) return 'windows';
  if (/Linux|X11/.test(agent)) return 'linux';
  return 'unknown';
}

export type CreateResult =
  | { ok: true; requestId: string; secret: string; expiresInMs: number }
  | { ok: false; reason: 'busy' };

export function createRequestStore(codes: PairingCodes, now: () => number = Date.now) {
  const entries = new Map<string, Entry>();
  let made: { at: number; source: string }[] = [];

  function sweep(at: number): void {
    made = made.filter((each) => each.at > at - WINDOW_MS);
    for (const [id, entry] of entries) {
      if (entry.createdAt + RECORD_MS <= at) entries.delete(id);
    }
  }

  // Still waiting for the phone, or allowed and its code not yet collected.
  function open(entry: Entry, at: number): boolean {
    if (entry.state === 'pending') return entry.expiresAt > at;
    if (entry.state === 'approved' && !entry.delivered && entry.code) return codes.status(entry.code).status === 'pending';
    return false;
  }

  function end(entry: Entry): void {
    if (entry.code && !entry.delivered) codes.cancel(entry.code);
    entry.state = 'cancelled';
  }

  function secretMatches(entry: Entry, secret: string): boolean {
    const given = digest(secret);
    return given.length === entry.secret.length && timingSafeEqual(given, entry.secret);
  }

  return {
    create(input: { device: unknown; userAgent: string | undefined; source: string }): CreateResult {
      const at = now();
      sweep(at);
      if (made.filter((each) => each.source === input.source).length >= MAX_PER_SOURCE) return { ok: false, reason: 'busy' };
      // The same source asking again replaces its own open request.
      for (const entry of entries.values()) if (entry.source === input.source && open(entry, at)) end(entry);
      const openCount = [...entries.values()].filter((entry) => open(entry, at)).length;
      if (openCount >= MAX_OPEN || made.length >= MAX_PER_WINDOW) return { ok: false, reason: 'busy' };
      const id = randomBytes(16).toString('base64url');
      const secret = randomBytes(32).toString('base64url');
      entries.set(id, {
        id, secret: digest(secret), device: cleanDevice(input.device), platform: platformOf(input.userAgent), source: input.source,
        createdAt: at, expiresAt: at + REQUEST_TTL_MS, state: 'pending', code: null, delivered: false,
      });
      made.push({ at, source: input.source });
      return { ok: true, requestId: id, secret, expiresInMs: REQUEST_TTL_MS };
    },

    /** The asking device's poll. null: no such request or the wrong secret (the caller counts it as a failed sign-in). */
    status(requestId: string, secret: string): DeviceApprovalRequestStatus | null {
      const at = now();
      sweep(at);
      const entry = entries.get(requestId);
      if (!entry || !secretMatches(entry, secret)) return null;
      if (entry.state === 'denied') return { status: 'denied' };
      if (entry.state === 'approved' && entry.code) {
        if (entry.delivered) return { status: 'done' };
        const code = codes.status(entry.code);
        if (code.status !== 'pending') return { status: 'expired' };
        entry.delivered = true;
        return { status: 'approved', code: entry.code, expiresInMs: code.expiresInMs };
      }
      if (entry.state === 'pending' && entry.expiresAt > at) return { status: 'pending', expiresInMs: entry.expiresAt - at };
      return { status: 'expired' };
    },

    /** The asking device gave up. False: no such request or the wrong secret. */
    cancel(requestId: string, secret: string): boolean {
      const entry = entries.get(requestId);
      if (!entry || !secretMatches(entry, secret)) return false;
      if (open(entry, now())) end(entry);
      return true;
    },

    /** What the phone shows; null once it can't be allowed (or never was). */
    lookup(requestId: string): DeviceApprovalRequestInfo | null {
      const at = now();
      sweep(at);
      const entry = entries.get(requestId);
      if (!entry || entry.state !== 'pending' || entry.expiresAt <= at) return null;
      return { device: entry.device, platform: entry.platform, createdAt: entry.createdAt, expiresInMs: entry.expiresAt - at, source: entry.source };
    },

    /** unknown: not open (expired, cancelled, never); decided: allowed or declined already. */
    decide(requestId: string, allow: boolean, approver?: Approver): 'ok' | 'unknown' | 'decided' {
      const at = now();
      sweep(at);
      const entry = entries.get(requestId);
      if (!entry) return 'unknown';
      if (entry.state === 'approved' || entry.state === 'denied') return 'decided';
      if (entry.state !== 'pending' || entry.expiresAt <= at) return 'unknown';
      if (allow) {
        entry.code = codes.issue(approver ? { kind: 'approval', ...approver } : undefined);
        entry.state = 'approved';
      } else {
        entry.state = 'denied';
      }
      return 'ok';
    },

    /** For the phone: what became of a request it saw. null: never known here (or forgotten). */
    outcome(requestId: string): DeviceApprovalOutcome | null {
      const at = now();
      sweep(at);
      const entry = entries.get(requestId);
      if (!entry) return null;
      if (entry.state === 'denied') return { status: 'denied' };
      if (entry.state === 'approved' && entry.code) {
        const code = codes.status(entry.code);
        if (code.status === 'used') return { status: 'used', usedAt: code.usedAt, device: code.device };
        return code.status === 'pending' ? { status: 'approved' } : { status: 'expired' };
      }
      if (entry.state === 'pending' && entry.expiresAt > at) return { status: 'pending', expiresInMs: entry.expiresAt - at };
      return { status: 'expired' };
    },

    /** Ends the login an allowed request became. null: never known here. */
    revoke(requestId: string): boolean | null {
      const entry = entries.get(requestId);
      if (!entry) return null;
      return entry.state === 'approved' && entry.code ? codes.revoke(entry.code) : false;
    },

    /** Turned off: nothing open stays usable. */
    endAll(): void {
      const at = now();
      for (const entry of entries.values()) if (open(entry, at)) end(entry);
    },
  };
}

export type RequestStore = ReturnType<typeof createRequestStore>;
