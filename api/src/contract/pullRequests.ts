// A branch's pull request as the host reads it from the forge (ADR 0088:
// src/git/pr-checks.ts, the one adapter to gh) and hands it to modules
// (ModuleHost pullRequests; the ledger's stuck merges). The single source of its fixed
// values; imports nothing.

/** Whether the pull request is still open, merged or closed (gh's OPEN, MERGED, CLOSED, lower case). */
export type PullRequestState = 'open' | 'merged' | 'closed';

/** How its auto-merge merges, when on (gh's mergeMethod MERGE, SQUASH, REBASE, lower case). */
export const AUTO_MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;
export type AutoMergeMethod = (typeof AUTO_MERGE_METHODS)[number];

/**
 * Whether GitHub says it can merge now: GitHub's MergeStateStatus, lower
 * case (its documented values, GraphQL enum, 2026-12). `clean`: mergeable,
 * its checks passing. A value not listed here is not read (left out, as
 * when gh gives none).
 */
export const MERGE_STATES = ['behind', 'blocked', 'clean', 'dirty', 'draft', 'has_hooks', 'unknown', 'unstable'] as const;
export type MergeState = (typeof MERGE_STATES)[number];
