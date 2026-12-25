// A worktree made for a session: its folder, and the commit it started from
// (null: unknown). One type for the ports (module-host/types.ts
// HestiaModule.sessionWorktree) and the core (sync/worktree-owners.ts
// OwnedWorktree): in the contract, a leaf both import, so neither imports
// the other (test/import-graph.test.ts).
export type SessionWorktree = { path: string; baseCommit: string | null };
