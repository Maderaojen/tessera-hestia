// The numbers of the turn changes (index.ts), in one place.
export const TURN_CHANGES_TUNING = {
  // Turn snapshots older than this are removed (each conversation's latest stays).
  retentionDays: 30,
  // The latest this many turns of a conversation are listed with their counts.
  turnsListed: 50,
  // Staging the work tree reads every changed and untracked file.
  snapshotTimeoutMs: 30_000,
  // Untracked files bigger than this (media, archives, dumps) are left out
  // of a snapshot: every snapshot keeps its files in the repo's objects.
  // Tracked files are taken whatever their size; git already keeps them.
  snapshotMaxUntrackedBytes: 5 * 1024 * 1024,
  // A scope's counts for two commits never change; this many are kept so
  // opening the scope menu again reads only what is new.
  scopeCacheEntries: 1000,
  // A turn's start with what HEAD took in from elsewhere laid on it
  // (outside.ts) is a merge and a commit; this many are kept.
  outsideBaseCacheEntries: 1000,
} as const;
