import type { UpkeepBudget, UpkeepQuietTarget } from '../../contract/upkeep.js';

// What the backend may use of the host (ADR 0048): the one place these
// numbers are kept. Generous for a host with a few dozen sessions; the
// pacing that holds the backend to them is the next step (architecture
// data, host-upkeep).
export const DEFAULT_BUDGET: UpkeepBudget = {
  tickMs: 300,
  // 14 sessions at normal speed start 500–700 a minute once a poll pass reads
  // tmux and ps once (2026-10-27, dev); 600 had the pace see-saw around it.
  spawnsPerMinute: 900,
  rssMb: 600,
  eventLoopP99Ms: 100,
  transcriptMbPerMinute: 20,
};

// What a quiet host should cost (Q-T1268, the ticket's line): a dozen
// sessions or more, at most one of them going, no terminal view open,
// started about 470 processes a minute on dev (2026-12-14) and nothing said
// so: the budget above is six times that. A minute of such samples over
// spawnsPerMinuteMax is reported (GET /api/upkeep `quiet`, and once in the
// log when it goes over); nothing is slowed for it. An open terminal view
// costs about 170–200 a minute of its own (its captures), and the host
// status page about 90 (its own tools): the first isn't quiet, the second
// is counted, so read the numbers with that page closed.
export const QUIET_TARGET: UpkeepQuietTarget = { spawnsPerMinuteMax: 150, busySessionsMax: 1, samples: 6 };

/** How often a sample is taken, and how many are kept (15 minutes). */
export const SAMPLE_SECONDS = 10;
export const SAMPLES_KEPT = 90;

// Holding the backend to the budget: while a sample is over on what the
// poller drives (how long a pass takes, the processes it starts, how late
// the event loop runs), the poller slows by PACE_UP a sample, up to the
// core's maximum; once a sample is within budget it comes back by
// PACE_DOWN a sample.
export const PACE_UP = 0.5;
export const PACE_DOWN = 0.25;
export const PACED_MEASURES = ['tickMs', 'spawnsPerMinute', 'eventLoopP99Ms'] as const;

// Clearing up after itself (docs/specs/host-upkeep.md step 4), once an hour:
// the service's log beyond LOG_MAX_BYTES is kept as one old file and started
// again; what a purged session or a session nobody records left behind goes
// once it is older than LEFT_BEHIND_MS (a day: never something just made).
export const CHORE_INTERVAL_MS = 60 * 60_000;
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LEFT_BEHIND_MS = 24 * 60 * 60_000;
// The last resort before the system kills it: a backend over rssRestartMb()
// for RSS_RESTART_SAMPLES samples in a row (a minute) records why and exits,
// and its service starts it again; the tmux sessions and their CLIs keep
// running (install.sh: KillMode=process, AbandonProcessGroup).
// The line follows the heap ceiling the backend runs with (V8's
// heap_size_limit: install.sh's SERVICE_HEAP_CEILING_MB plus V8's young
// generation), so the two can't disagree: that, plus what the process holds
// outside the heap, at most RSS_RESTART_MAX_MB (a backend with no ceiling,
// or one not reinstalled since 1536, stays at 2048 as before). Outside the
// heap was 600–800 MB on dev with ~1000 processes started a minute
// (2026-12-10, Q-T1054: rss 830–1075 MB, heap used 180–360 MB): with
// ceiling 768 the line is 1600 MB, above that steady state, so it doesn't
// restart again and again.
export const RSS_OUTSIDE_HEAP_MB = 640;
export const RSS_RESTART_MAX_MB = 2048;
export const RSS_RESTART_SAMPLES = 6;

/** The memory line in MB for a backend whose heap may grow to `heapLimitBytes` (v8.getHeapStatistics().heap_size_limit). */
export function rssRestartMb(heapLimitBytes: number): number {
  return Math.min(RSS_RESTART_MAX_MB, Math.round(heapLimitBytes / (1024 * 1024)) + RSS_OUTSIDE_HEAP_MB);
}
// What the journal of clear-ups keeps.
export const JOURNAL_KEPT = 200;
