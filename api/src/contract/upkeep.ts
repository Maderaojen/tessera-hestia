// The host's load as Hestia measures its own work on it (ADR 0048): a built-in extension, api/src/extensions/upkeep/,
// with its route under /api/upkeep; GET /meta lists UPKEEP_CAPABILITY while
// it is there. Taking it out leaves the backend as it was, unmeasured.

export const UPKEEP_MODULE_ID = 'upkeep';
export const UPKEEP_CAPABILITY = 'host_upkeep';
export type UpkeepCapability = typeof UPKEEP_CAPABILITY;

/** What the backend may use of the host; a sample over any of these is over budget. */
export type UpkeepBudget = {
  /** A poll pass over every session, on average over the sample. */
  tickMs: number;
  /** Processes started (tmux, ps, git …). */
  spawnsPerMinute: number;
  /** The backend's resident memory. */
  rssMb: number;
  /** How late the event loop ran, the 99th percentile. */
  eventLoopP99Ms: number;
  /** Transcript text parsed. */
  transcriptMbPerMinute: number;
};
export type UpkeepMeasure = keyof UpkeepBudget;
export const UPKEEP_MEASURES: readonly UpkeepMeasure[] = ['tickMs', 'spawnsPerMinute', 'rssMb', 'eventLoopP99Ms', 'transcriptMbPerMinute'];

/** One sample: what the backend did over the last `windowSeconds`. */
export type UpkeepSample = {
  at: string;
  windowSeconds: number;
  sessions: number;
  /**
   * What the window's passes found, the most any one saw (Q-T1268): sessions
   * with something going (a reply, a launch …), shown in a chat on a
   * screen, and open in a terminal view. Absent from a backend before them.
   */
  busySessions?: number;
  viewedSessions?: number;
  terminalViews?: number;
  ticks: number;
  tickMs: number;
  tickMsMax: number;
  spawnsPerMinute: number;
  rssMb: number;
  heapMb: number;
  eventLoopP99Ms: number;
  transcriptMbPerMinute: number;
  /** Transcript records kept in memory between polls. */
  transcriptCacheMb: number;
  /** How much slower than normal the poller went (1: normal), set from the sample before. */
  pace: number;
};

/** What the backend clears up after itself: its log, a purged session's uploads, a tmux session nobody records, itself (a restart over memory). */
export type UpkeepChore = 'log' | 'uploads' | 'tmux' | 'memory';
/** One clear-up that did something. */
export type UpkeepJournalEntry = { at: string; chore: UpkeepChore; removed: string[] };

/**
 * The target for a quiet host (Q-T1268): over the last `samples` samples,
 * each with at most `busySessionsMax` sessions going and no terminal view
 * open, the processes started stay at most `spawnsPerMinuteMax` a minute.
 * Not a budget: nothing slows down for it, it only says so.
 */
export type UpkeepQuietTarget = { spawnsPerMinuteMax: number; busySessionsMax: number; samples: number };
/** The target checked against the latest samples: `quiet` whether they were all quiet; then their processes a minute (else null) and whether over. */
export type UpkeepQuietCheck = UpkeepQuietTarget & { quiet: boolean; spawnsPerMinute: number | null; over: boolean };

/** GET /api/upkeep */
export type UpkeepReport = {
  budget: UpkeepBudget;
  /** Oldest first, up to the last 15 minutes. */
  samples: UpkeepSample[];
  /** The measures the latest sample is over budget on. */
  over: UpkeepMeasure[];
  /** The quiet host's target against the latest samples (Q-T1268); absent from a backend before it. */
  quiet?: UpkeepQuietCheck;
  /** The latest clear-ups that did something, newest first (up to 20). */
  journal: UpkeepJournalEntry[];
};
