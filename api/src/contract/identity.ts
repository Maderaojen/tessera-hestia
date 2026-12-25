// Which install a backend is (capability install_identity;
// docs/plans/host-routes.md): one app entry per install, whichever way it
// is reached — a Tailscale URL, SSH at home, SSH from outside.
//
// - GET /meta `identity.installId`: made once per install, kept in its
//   state folder, so a dev install and a production one on the same
//   machine are never the same.
// - POST /identity/proof (no login): that the backend at the end of a way
//   holds this device's login, without the device sending its token. The
//   app sends its login's public id and a fresh nonce; the backend answers
//   with HMAC-SHA256 keyed by the token's digest (which is all it keeps)
//   over identityProofInput(nonce). The app works out the same from its own
//   token and compares. A way whose answer doesn't match is another
//   backend: no token goes there. An unknown login is answered with a mac
//   from a key of the backend's own, the same shape, so the endpoint says
//   nothing about which logins exist.

export const IDENTITY_PROOF_VERSION = 1;

export type ApiIdentity = { installId: string };

export type IdentityProofRequest = {
  /** The login's public id: sha256 hex of `hestia-session-id:` + sha256 hex of the token (loginPublicId). */
  session: string;
  /** 16–128 characters of [A-Za-z0-9_-], fresh each time. */
  nonce: string;
};

export type IdentityProofResponse = {
  v: typeof IDENTITY_PROOF_VERSION;
  installId: string;
  /** base64url HMAC-SHA256(key: utf-8 of the token's sha256 hex, identityProofInput(nonce)). */
  mac: string;
};

export const IDENTITY_NONCE = /^[A-Za-z0-9_-]{16,128}$/;
export const IDENTITY_SESSION = /^[0-9a-f]{64}$/;

/** What the mac is computed over. */
export function identityProofInput(nonce: string): string {
  return `hestia-identity-proof:v${IDENTITY_PROOF_VERSION}:${nonce}`;
}

/** The string a login's public id is the sha256 hex of, from its token's sha256 hex. */
export function loginPublicIdInput(tokenDigestHex: string): string {
  return `hestia-session-id:${tokenDigestHex}`;
}

export function isIdentityProofResponse(value: unknown): value is IdentityProofResponse {
  const body = value as IdentityProofResponse;
  return !!body && typeof body === 'object' && body.v === IDENTITY_PROOF_VERSION
    && typeof body.installId === 'string' && body.installId.length > 0 && typeof body.mac === 'string' && body.mac.length > 0;
}
