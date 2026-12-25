import { randomBytes } from 'node:crypto';
import { MEDIA_TOKEN_TTL_MS } from '../config.js';
import { digest } from './digest.js';
import type { Account } from './types.js';

// An <img> can't send the bearer header either, and a page shows many
// images, each loaded (and reloaded) whenever the browser likes — a
// one-use ticket per image would mean a request per thumbnail. So a
// logged-in client gets a media token instead: reusable, but good only for
// reading uploaded images (server.ts's MEDIA_PATH), only for
// MEDIA_TOKEN_TTL_MS, and tied to the login it came from, so logging out
// ends it too. What it can leak (a log line holding an image URL) is some
// of the user's own pictures for a few minutes, never a way in.
// Whether that login still holds is index.ts's to say (mediaTokenAccount).
type MediaToken = { account: Account; expiresAt: number; session: string };
const mediaTokens = new Map<string, MediaToken>();

export function issueMediaToken(sessionToken: string, account: Account): string {
  const now = Date.now();
  for (const [key, entry] of mediaTokens) if (entry.expiresAt <= now) mediaTokens.delete(key);
  const token = randomBytes(32).toString('hex');
  mediaTokens.set(digest(token), { account, expiresAt: now + MEDIA_TOKEN_TTL_MS, session: digest(sessionToken) });
  return token;
}

/** What a token stands for, or null; looked up even once expired, never spent. */
export function mediaTokenEntry(token: string): Readonly<MediaToken> | null {
  return mediaTokens.get(digest(token)) ?? null;
}

/** Ends every image token handed out under a login (its digest). */
export function dropMediaTokensOf(session: string): void {
  for (const [key, entry] of mediaTokens) if (entry.session === session) mediaTokens.delete(key);
}
