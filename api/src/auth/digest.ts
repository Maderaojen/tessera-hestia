import { createHash } from 'node:crypto';

// What logins, tickets, image tokens and pairing codes are kept under: the
// SHA-256 of the secret, never the secret. A Map lookup compares keys with
// ordinary string equality, whose running time depends on how much of a guess
// matches; a digest can't be steered byte by byte, so the lookup leaks nothing.
export function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
