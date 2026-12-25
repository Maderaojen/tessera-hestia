// The dev deploy timeline (docs/specs/deploy-timeline.md; the user: 「我現在
// 根本不知道誰已經上線，時間續長怎樣」): what went live on this host's dev and
// when, in order, with the pull requests (and their tickets) each deploy
// carried; what is merged and still waiting for a deploy; the tickets whose
// app preview was said 沒問題 (on their way, not merged yet); and whether
// the web files the asking app runs are the latest live ones.
//
// The deploys themselves are not Hestia's: dev-platform's rollout keeps
// them (`rollout history --json`, one entry per state change; ADR 0132).
// The backend's adapter (api/src/deploys/rollout.ts) is the only reader;
// what it reads becomes contract/deployLog.ts's lines, and everything past
// them is these types. Dev runs on nova alone (2026-12-24): a backend
// on a host rollout doesn't deploy dev on has no log.
//
// A built-in module (api/src/extensions/deploy-timeline/), its routes under
// /api/deploy-timeline; GET /meta lists DEPLOY_TIMELINE_CAPABILITY while it
// is there. Versioned: DEPLOY_TIMELINE_VERSION is the report's format;
// fields are only added within a version, and an app reads a field it
// doesn't know as absent.

import type { WorkStages } from './workStages.js';

export const DEPLOY_TIMELINE_MODULE_ID = 'deploy-timeline';
export const DEPLOY_TIMELINE_CAPABILITY = 'deploy_timeline';
export type DeployTimelineCapability = typeof DEPLOY_TIMELINE_CAPABILITY;
export const DEPLOY_TIMELINE_VERSION = 1;

/**
 * Where one deploy is (the deploy log's states, contract/deployLog.ts): `live` up and checked;
 * `verifying` up, its check asked again next round; `unverified` up, the
 * check didn't pass; `retrying` failed for now, put back, tried again next
 * round; `rolled_back` failed, put back, that commit skipped from now on;
 * `broken` failed and putting it back didn't help either.
 */
export const DEPLOY_RESULTS = ['live', 'verifying', 'unverified', 'retrying', 'rolled_back', 'broken'] as const;
export type DeployResult = (typeof DEPLOY_RESULTS)[number];

/** Whether a deploy in this state left its commit up (live or still being checked). */
export function deployIsUp(result: DeployResult): boolean {
  return result === 'live' || result === 'verifying' || result === 'unverified';
}

/** A ticket a pull request carried, as the ledger knows it (absent: the host has no ledger, or it doesn't know the pull request). */
export type DeployTicket = {
  id: string;
  title: string;
  /** Its project (the ledger's list id). */
  project: string | null;
  /** The conversation it belongs to now; null when none is known. */
  session: string | null;
  /**
   * Added 2026-11-23 (optional; the user: 「點擊之後會對應到實際的工作內容（而且
   * 是我當初提的需求，和工單一致，而不是commit）」): the person's own words it
   * was opened with (null: none), what it is in now (the ledger's phase,
   * its own word for it: the app says it as the ledger does), and its
   * conversation's number (null: not known).
   */
  quote?: string | null;
  state?: string;
  sessionNo?: number | null;
  /** Added 2026-12-06 (optional, ADR 0100): its number as a person reads it (`Q-T128`); null: none yet. */
  ref?: string | null;
};

/** One merged pull request (a merge commit on the default branch: `Merge pull request #N from owner/branch`). */
export type DeployPullRequest = {
  number: number;
  /** The branch it merged, without its owner. */
  branch: string;
  /** Its title as the merge commit has it (the line after the subject); null when it has none. */
  title: string | null;
  /** The merge commit. */
  commit: string;
  /** When it was merged (the merge commit's time, ISO 8601). */
  mergedAt: string;
  tickets: DeployTicket[];
  /**
   * Only for one no ticket carried (not sent from Hestia's tickets, so
   * nothing else says what it was): the commits it brought, newest first,
   * at most MAX_PULL_REQUEST_COMMITS (absent: git couldn't tell), and how
   * many more. Added 2026-11-23 (optional).
   */
  commits?: DeployCommit[];
  moreCommits?: number;
  /** Its page on GitHub, when the repo's remote is GitHub's; absent otherwise. Added 2026-11-23 (optional). */
  url?: string;
  /**
   * How far it has gone through its four stages (contract/workStages.ts,
   * dev-platform's work-stages), when that is known. Absent: nothing to
   * read it from yet, or not known there. Added 2026-11-23 (optional).
   */
  stages?: WorkStages;
};

/** A commit as the timeline lists it: its short id and its subject. */
export type DeployCommit = { sha: string; subject: string };
/** At most this many commits listed for a pull request no ticket carried. */
export const MAX_PULL_REQUEST_COMMITS = 8;

/** One deploy: every line of the deploy log for the same commit and start, as it stands now. */
export type Deploy = {
  /** `<to>@<started>`: stable while its state changes. */
  id: string;
  /** The commit it put up, and the one that was up before (null: none known). */
  to: string;
  from: string | null;
  /** When it started, and when it last changed (ISO 8601). */
  started: string;
  at: string;
  result: DeployResult;
  /** The step it stopped at (`build`, `health`, `verify`), when it did. */
  step?: string;
  /** The pull requests it brought (merged after `from`, up to `to`), oldest first; empty when none, or git couldn't say. */
  pullRequests: DeployPullRequest[];
};

/** A ticket whose app preview was said 沒問題 (the preview's `seen`), not merged yet: what comes next. */
export type PlannedChange = {
  /** The preview's id. */
  id: string;
  label: string;
  /** When 沒問題，開始測試 was pressed (ISO 8601): the order they are planned in. */
  seenAt: string;
  tickets: DeployTicket[];
};

/** Whether the web files an app runs are the latest live ones (`?running=<commit>`). */
export type RunningVersion = {
  commit: string;
  /** `current` the live commit; `older` one the live commit has; `newer` one it doesn't have (a preview, a branch); `unknown` git can't tell. */
  state: 'current' | 'older' | 'newer' | 'unknown';
};

/** Why there is no timeline: no log (rollout doesn't deploy this backend's project on this host), or it couldn't be read. */
export type DeployLogMissing = 'missing' | 'unreadable';

/** GET /api/deploy-timeline[?running=<commit>]. */
export type DeployTimelineReport = {
  version: typeof DEPLOY_TIMELINE_VERSION;
  /** The deploy tool's name for this backend's project (rollout's, `tessera-hestia-dev`). */
  project: string;
  host: string | null;
  /** Null: the log is there and was read; else why not (the app says 「看不到上線紀錄」, never an empty timeline). */
  unread: DeployLogMissing | null;
  /** Newest first. */
  deploys: Deploy[];
  /** Merged after the commit up now, waiting for a deploy (its checks, the next round), oldest first. */
  queued: DeployPullRequest[];
  /** Oldest 沒問題 first. */
  planned: PlannedChange[];
  /** The commit up now and since when; null when none is known. */
  live: { commit: string; at: string } | null;
  /** Present when `running` was asked. */
  running?: RunningVersion;
};
