// The frontend's own links the backend hands out (a notification's tap, a
// spawned work's "open"): built here, so the API never spells a frontend
// route itself. The frontend's router declares the routes; a chat reads these query parameters.

/** The chat's query parameters that open a branch line's or a delegation's panel. */
export const SESSION_LINK_PARAMS = { fork: 'fork', delegation: 'delegation' } as const;

/** `/session/<id>`, opening one branch line's or delegation's panel when given. */
export function sessionLink(sessionId: string, open: { fork?: string; delegation?: string } = {}): string {
  const query = open.fork !== undefined
    ? `?${SESSION_LINK_PARAMS.fork}=${encodeURIComponent(open.fork)}`
    : open.delegation !== undefined
      ? `?${SESSION_LINK_PARAMS.delegation}=${encodeURIComponent(open.delegation)}`
      : '';
  return `/session/${sessionId}${query}`;
}
