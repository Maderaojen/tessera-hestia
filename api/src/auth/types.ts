import type { LoginGrantKind } from '../contract/auth.js';

// Who a login token belongs to. localOnly: an account from
// AUTH_LOCAL_USERS, usable only from this machine (see isLocalRequest).
export type Account = { username: string; localOnly: boolean };

// Who let a login in, when another signed-in device did: approving its request
// (device-approval) or showing it an invite code (device-invite). `session`
// is the digest of that device's login — the same kind of key this file
// is keyed by, never a token — kept so the list can say whether that login
// still exists; `device` is that device's name at the time, kept even
// after its login is gone: it's the history of how this one got in.
export type LoginGrant = { kind: LoginGrantKind; session: string; device: string | null; at: number };
