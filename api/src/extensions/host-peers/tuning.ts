// The host-peers module's numbers, in one place (docs/specs/host-peers.md 第二層).

export const HOST_PEERS_TUNING = {
  /** How often every source is read (and once right after one is added). */
  pullEveryMs: 15 * 60_000,
  /** The first pass after the backend starts. */
  firstPullAfterMs: 60_000,
  /** One request to the other host: its status, its manifest, one file. */
  requestTimeoutMs: 30_000,
  /** The most bytes a manifest may have. */
  manifestMaxBytes: 16 * 1024 * 1024,
  /** At most this many files are copied from one source in one pass; the rest the next. */
  filesPerPass: 400,
} as const;
