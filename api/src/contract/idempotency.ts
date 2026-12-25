// A request sent again, counted once (capability idempotency_keys;
// docs/plans/host-routes.md): a device switching ways — Tailscale turned
// off, SSH from outside — may lose the answer to a request that had in
// fact arrived, and sends it again on the new way. A non-GET request that
// carries this header with the same key, from the same login, within
// IDEMPOTENCY_WINDOW_MS, gets the first one's answer (status and body)
// without being done again; one sent while the first is still running
// waits for it. Only sent to a backend that lists the capability: an
// older one's CORS doesn't allow the header.

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
/** How long a key is remembered. */
export const IDEMPOTENCY_WINDOW_MS = 10 * 60_000;
/** At most this many remembered at once (the oldest go first). */
export const IDEMPOTENCY_MAX_KEYS = 2000;
/**
 * How long a repeat waits for the first request with its key to answer;
 * past it, 409 idempotency_key_in_progress (never done twice, never left
 * hanging).
 */
export const IDEMPOTENCY_WAIT_MS = 30_000;
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;
/** Set on an answer given again from memory. */
export const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotency-Replayed';
