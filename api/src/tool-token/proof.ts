// The API proving to the hestia command that it is this install's, before
// the command sends it the local tool token (auth/index.ts issueLocalToolToken).
// The command only knows the API by 127.0.0.1:PORT, and while the API is
// down (a restart, an upgrade) any other program on this machine — another
// account's too, on a shared Linux host — can listen there and collect the
// token from the next command run. So the command first sends a fresh
// random challenge with no token (GET /api/health); only the API holding
// the token can answer it with HMAC-SHA256(token, label + challenge). The
// command checks that, then sends the token. Neither the token nor anything
// that stands in for it goes to a listener that can't answer.
//
// An API from before this (no answer) is refused with the fixed code
// tool_api_unverified rather than trusted: the command and the API are
// installed together, so that only happens mid-upgrade, and a restart of
// the API fixes it. A command from before this still works with a newer
// API (the token is accepted as before).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOOL_CHALLENGE_HEADER = 'x-hestia-tool-challenge';
export const TOOL_PROOF_HEADER = 'x-hestia-tool-proof';
/** The command's refusal when the API at its port can't prove itself. */
export const TOOL_API_UNVERIFIED = 'tool_api_unverified';

const LABEL = 'hestia-tool-proof-v1\n';
const CHALLENGE = /^[0-9a-f]{32}$/;

export const newToolChallenge = (): string => randomBytes(16).toString('hex');

/** Whether a header value is a challenge this answers (128 random bits, hex). */
export const isToolChallenge = (value: unknown): value is string => typeof value === 'string' && CHALLENGE.test(value);

/** The answer to `challenge` by whoever holds `token`. */
export function toolProof(token: string, challenge: string): string {
  return createHmac('sha256', token).update(LABEL + challenge).digest('hex');
}

/** Whether `proof` answers `challenge` for `token`, compared in constant time. */
export function provesToolToken(token: string, challenge: string, proof: string | null): boolean {
  if (proof === null) return false;
  const expected = Buffer.from(toolProof(token, challenge));
  const given = Buffer.from(proof);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
