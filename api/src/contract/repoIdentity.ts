// The same repository on every host: its first commit and its remote,
// normalized (gitRemote.ts). Project ids differ from host to host; two
// projects are the same one only when both of these are equal (ADR 0064 §3,
// docs/specs/host-peers.md §5b).

export type RepoIdentity = { rootCommit: string; remote: string };

export const sameRepo = (a: RepoIdentity, b: RepoIdentity): boolean => a.rootCommit === b.rootCommit && a.remote === b.remote;
