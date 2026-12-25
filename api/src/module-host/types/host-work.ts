// What the host is busy with, and what it can't fix itself.
// Part of the module host's types: modules reach it through ../types.ts.

/** A heavy job running on the host (ModuleHost.jobs). */
export type ModuleHeavyJob = {
  label: string;
  cwd: string;
  startedAt: string;
  endsAt?: string;
  percent?: number;
  for?: { worktree?: string; ticket?: string };
};

/** A heavy job waiting for its place (ModuleHost.jobs.queue). */
export type ModuleWaitingJob = {
  label: string;
  cwd: string;
  queuedAt: string;
  behind?: string;
  startsAt?: string;
  for?: { worktree?: string; ticket?: string };
};

/** A heavy job heavy-run found stuck (ModuleHost.jobs.queue's `stuck`; src/host-load/heavy-jobs.ts's StuckHeavyJob). */
export type ModuleStuckJob = {
  /** heavy-run's run id: the same stuck job found again has the same one. */
  run: string;
  label: string;
  cwd: string;
  /** `holder-gone`: its heavy-run is gone but what it started still holds the place; `left-behind`: the job ended but what it started still holds the place; `no-progress`: none for far longer than usual. */
  reason: 'holder-gone' | 'left-behind' | 'no-progress';
  startedAt: string;
  detectedAt: string;
  lastActivityAt?: string;
  /** When the job ended, for `left-behind`. */
  endedAt?: string;
  usualSeconds?: number;
  thresholdSeconds?: number;
  registeredPid: number;
  registeredAlive: boolean;
  /** The pids really holding the place, and those and what they started (commands cut short). */
  holders: number[];
  processes: { pid: number; ppid: number; elapsed: string; command: string }[];
  /** The labels of the jobs waiting for a place when it was found. */
  waitingBehind: string[];
  /** When the place was free again; absent: still held. */
  resolvedAt?: string;
  resolvedBy?: 'ended';
  for?: { worktree?: string; ticket?: string };
  /** The record's file, with everything heavy-run looked at. */
  evidence: string;
};

/** A host problem fleet can't fix itself (ModuleHost.hostHealth; src/host-load/tessera-queue.ts's FleetNeedsHuman). */
export type ModuleNeedsHuman = {
  /** The same problem on the same host and slot keeps its id; back again later, it has a new `detectedAt`. */
  id: string;
  host: string;
  scope: 'host' | 'slot';
  slot: string | null;
  probe: string;
  detectedAt: string;
  updatedAt: string;
  what: string;
  tried: string[];
  /** What a person has to do. */
  do: string;
  /** When fleet's own check passed again; null: still open. */
  resolvedAt: string | null;
};

/**
 * The host's heavy jobs running now — test suites, browser tests, app
 * builds queued through heavy-run (src/host-load/heavy-jobs.ts, the one
 * adapter to its run records): what each is, the folder it runs in and
 * since when; those started more than `withinHours` ago are left out.
 * None when the host has no heavy-run. Version 4 (2026-11-21, only
 * added; optional: without it a module knows of none). 2026-11-22, only
 * added: a running job's `endsAt` and `percent` (from its earlier runs)
 * and `for` (the worktree and ticket tag heavy-run found for it), each
 * optional; and `queue` (optional: an older host has only `running`),
 * the running jobs and those waiting for a place — when each asked,
 * whose place it should get (`behind`, a label) and about when it starts.
 * 2026-11-22, only added: the queue's `unread` (optional), set when
 * heavy-run's records couldn't be read at all (no heavy-run on the host,
 * or its folder unreadable), so empty lists there mean "can't tell".
 * 2026-11-23, only added: the queue's `stuck` (optional: an older host
 * doesn't say), the jobs heavy-run found stuck — those still holding
 * their place, and those freed within `withinHours` (`resolvedAt`) —
 * from its stuck records, a documented interface.
 */
export type ModuleJobsPort = {
  running(withinHours: number): Promise<ModuleHeavyJob[]>;
  queue?(withinHours: number): Promise<{ running: ModuleHeavyJob[]; waiting: ModuleWaitingJob[]; stuck?: ModuleStuckJob[]; unread?: true }>;
};

/**
 * The needs-human records of every host in tessera-fleet's registry
 * (`fleet health --all --json`, src/host-load/tessera-queue.ts): open and
 * resolved; `unread`, the hosts that couldn't be asked (their records are
 * "can't tell", not "fixed"); `skipped`, records that couldn't be read,
 * each with a fixed code; `fleetFolder`, the real folder of the fleet
 * program (which project it belongs to). null: no fleet on this host.
 * Rejects when fleet fails. Version 4 (2026-12-11, only added; optional).
 */
export type ModuleHostHealthPort = {
  needsHuman(): Promise<{ records: ModuleNeedsHuman[]; unread: { host: string; reason: string }[]; skipped: { host: string; code: string; id: string | null }[]; fleetFolder: string } | null>;
};

/**
 * The backend's own load (host-load/report.ts): the poller's passes and
 * pace, and the transcript text parsed. Version 4.
 */
export type ModuleLoadPort = {
  /**
   * Called after each pass of the poller: how long it took and over how
   * many sessions, and what it found (`activity`: sessions with something
   * going, shown in a chat, open in a terminal view; 2026-12-14, only
   * added, absent when the pass couldn't tell); returns the unsubscribe.
   */
  onPollTick(listener: (ms: number, sessions: number, activity?: { busy: number; viewed: number; terminalViews: number }) => void): () => void;
  /** How much slower than usual the poller runs (1: as usual, up to maxPace). */
  pace(): number;
  setPace(factor: number): void;
  maxPace: number;
  /** The CLIs' transcript text parsed so far, and kept in memory now, in bytes. */
  transcripts(): { bytesParsed: number; cachedBytes: number };
};
