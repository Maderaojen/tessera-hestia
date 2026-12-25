/** Login session management, capability `auth_sessions`. No credential material. */
export type LoginSession = {
  id: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  current: boolean;
  /** What the device called itself when it signed in; absent for logins from before names were kept. */
  device?: string;
  /** Present when another signed-in device let this one in. */
  grantedBy?: LoginSessionGrant;
};

/** How another signed-in device let a login in: allowing its request (device-approval), showing it an invite code (device-invite), or pushing a code to it (connect-push). */
export const LOGIN_GRANT_KINDS = ['approval', 'invite', 'push'] as const;
export type LoginGrantKind = (typeof LOGIN_GRANT_KINDS)[number];

export type LoginSessionGrant = {
  kind: LoginGrantKind;
  /** That device's name at the time; null when it had none. Kept after its login is gone. */
  device: string | null;
  /** When it let this one in (ms since the epoch). */
  at: number;
  /** Whether the login it did that with still exists (it may have signed out, been revoked or expired since). */
  signedIn: boolean;
};

export type LoginSessionsResponse = { sessions: LoginSession[] };
export type RevokeLoginSessionResponse = { ok: true; revoked: boolean };
