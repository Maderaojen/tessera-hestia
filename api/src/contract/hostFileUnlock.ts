// Unlocking a locked file of the host (docs/specs/host-file-unlock.md; plan
// step 4b): the user proves it is them again — a passkey (WebAuthn) in a
// browser, a key kept on the device (Secure Enclave, Android Keystore) in
// the phone apps, or the host's sign-in password anywhere — and the
// backend grants this login one path (its realpath and (dev, ino)) for a
// few minutes. The grant counts only inside the backend's read checks; the
// always-blocked tier is never unlocked. Routes under
// /api/host-files/unlock, the user's own login only; GET /meta lists
// HOST_FILES_UNLOCK_CAPABILITY while the host-files extension has them.
// Binary fields are base64url.

export const HOST_FILES_UNLOCK_CAPABILITY = 'host_files_unlock';
export type HostFilesUnlockCapability = typeof HOST_FILES_UNLOCK_CAPABILITY;

/** How long a grant lasts, in minutes: the host's choice (PUT /unlock/settings). */
export const HOST_FILE_UNLOCK_MINUTE_CHOICES = [1, 5, 15] as const;
export type HostFileUnlockMinutes = (typeof HOST_FILE_UNLOCK_MINUTE_CHOICES)[number];
export const HOST_FILE_UNLOCK_MINUTES_DEFAULT: HostFileUnlockMinutes = 5;

/** Every number the unlock is bounded by: the only place they are set. */
export const HOST_FILE_UNLOCK_LIMITS = {
  /** A challenge is good this long, once. */
  challengeTtlMs: 2 * 60_000,
  /** Challenges a login holds at once (the oldest goes first). */
  challengesPerLogin: 5,
  /** Challenges a login may ask for in a minute. */
  challengesPerMinute: 20,
  /** Failed unlocks or registrations a login may have in `failureWindowMs`; past that, rate_limited until the window passes. */
  failures: 5,
  failureWindowMs: 15 * 60_000,
  /** Keys an account may have. */
  keysPerAccount: 20,
  /** Records kept. */
  logEntries: 200,
} as const;

/** What signs: a passkey (browser), a device key (the phone apps), or no key at all (the password). */
export type HostFileUnlockMethod = 'passkey' | 'device' | 'password';
export type HostFileUnlockKeyKind = 'passkey' | 'device';

/** What a device key signs (ECDSA P-256, SHA-256, DER): the challenge, said so it can't be anything else. */
export function deviceUnlockMessage(challenge: string): string {
  return `hestia-unlock:v1:${challenge}`;
}

/** WebAuthn algorithms accepted: ES256, RS256, Ed25519 (COSE ids). */
export const HOST_FILE_UNLOCK_ALGORITHMS = [-7, -257, -8] as const;

export type HostFileUnlockKey = {
  id: string;
  kind: HostFileUnlockKeyKind;
  /** The device's name when it was set up. */
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Set up by this login. */
  mine: boolean;
  /** A passkey's credential id (for allowCredentials). */
  credentialId?: string;
};

export type HostFileUnlockGrant = {
  id: string;
  /** As asked for. */
  path: string;
  kind: 'file' | 'dir';
  expiresAt: string;
  method: HostFileUnlockMethod;
  /** The device that unlocked it. */
  device: string | null;
  /** Unlocked by this login (only those open anything for it). */
  mine: boolean;
};

export type HostFileUnlockEvent = 'unlocked' | 'failed' | 'relocked' | 'key_added' | 'key_removed';

export type HostFileUnlockRecord = {
  at: string;
  event: HostFileUnlockEvent;
  /** The path (unlocked, failed, relocked), else null. */
  path: string | null;
  method: HostFileUnlockMethod | null;
  device: string | null;
};

/** GET /host-files/unlock */
export type HostFileUnlockState = {
  minutes: HostFileUnlockMinutes;
  minuteChoices: readonly HostFileUnlockMinutes[];
  keys: HostFileUnlockKey[];
  grants: HostFileUnlockGrant[];
  /** Newest first. */
  recent: HostFileUnlockRecord[];
};

/** POST /host-files/unlock/challenge */
export type HostFileUnlockChallengeRequest = { purpose: 'unlock'; path: string } | { purpose: 'register' };
export type HostFileUnlockChallenge = {
  challenge: string;
  expiresAt: string;
  /** What the path is (purpose unlock). */
  kind?: 'file' | 'dir';
  /** This account's keys. */
  keys: Pick<HostFileUnlockKey, 'id' | 'kind' | 'credentialId'>[];
};

/** POST /host-files/unlock/keys */
export type HostFileUnlockRegisterRequest =
  | { challenge: string; password: string; kind: 'passkey'; credentialId: string; publicKey: string; algorithm: number; clientDataJSON: string }
  | { challenge: string; password: string; kind: 'device'; publicKey: string; signature: string };

/** POST /host-files/unlock */
export type HostFileUnlockRequest =
  | { challenge: string; method: 'passkey'; credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }
  | { challenge: string; method: 'device'; keyId: string; signature: string }
  | { challenge: string; method: 'password'; password: string };

/** unlock_failed's `reason`. */
export const HOST_FILE_UNLOCK_FAILURES = ['password', 'signature', 'key_unknown'] as const;
export type HostFileUnlockFailure = (typeof HOST_FILE_UNLOCK_FAILURES)[number];
