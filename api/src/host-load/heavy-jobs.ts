import { open, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The host's heavy jobs (test suites, browser tests, app builds), running
// and waiting, as heavy-run says (the tessera-fleet repo):
// the one adapter to it, so nothing else knows its formats.
//
// Running: its run records (README 「Run records」), documented and
// versioned. One file per run, <state>/runs/<run id>.jsonl, a JSON object a
// line (`v` 1), its first a `run-start` (label, cwd, project, pid, lane,
// change, ts) and, once the job is over, a `run-end` (exit, duration). A
// record without `run-end` belongs to a job still running or to a heavy-run
// that was killed: its pid tells which. The run id starts with when it
// started (UTC, YYYYMMDDTHHMMSSZ), so only the records of the last
// `withinHours` count as running. How long a job usually takes is
// heavy-run's own rule (heavy_run_log.estimate): the median duration of the
// latest 5 finished runs of the same label in the same project, the
// successful ones when there are any. Only a record's head (run-start) and
// tail (run-end) are read, and a finished one once.
//
// Waiting: NOT a documented interface. While a job waits for its place,
// heavy-run keeps <state>/waiting-<pid>.json (its wait_for_place: pid,
// label, cwd, lane, change, asked in seconds since 1970) and removes it
// when the job starts. Read as host-config has it on 2026-11-22, with a
// real sample in test/host-load/heavy-jobs.test.ts; a file this can't read
// is skipped, so a changed heavy-run only loses the queue, never the
// running jobs. When heavy-run documents its queue, read that instead.
//
// Stuck: its stuck records (README 「Stuck records」), documented and
// versioned. One file per run, <state>/stuck/<run id>.json, one JSON object
// (`v` 1, `kind` "stuck"), written when a job holds its place but its
// heavy-run is gone (`holder-gone`: the place held by processes it left;
// `left-behind`: the job ended, its run-end written, yet what it started
// still holds the place a few minutes later, `ended` when; tessera-fleet
// PR #197) or it has made no progress for far longer than it usually takes
// (`no-progress`): who really holds the lock (`holders`, their `processes`),
// what was waiting behind it (`waiting`), evidence (`looks`, `events_tail`),
// and `resolved` (seconds since 1970) once the place is free again. Open
// ones are always listed, resolved ones of the last `withinHours`; only what
// Hestia shows is kept (commands cut short, at most a few processes), the
// rest is in the file, whose path each carries (`evidence`). A file this
// can't read, or of another version, is skipped, never an error. (The run
// it is about may also be dropped from `running`: its pid is dead.)
//
// A line of another version, an unknown kind or a line cut short is
// skipped, never an error. No records (heavy-run not on the host): none,
// with `unread` set, so whoever must not take "none" for granted (the
// ledger, before removing a worktree) can tell "nothing runs" from "can't
// tell".

/** Which change a job is for, as heavy-run found it (`change`): its worktree, and the ticket's tag from a `ticket/<tag>-…` branch. */
export type HeavyJobFor = { worktree?: string; ticket?: string };

export type HeavyJob = {
  label: string;
  cwd: string;
  startedAt: string;
  /** About when it ends, from its earlier runs; absent: none to go by. */
  endsAt?: string;
  /** How far it is (0–99), from its earlier runs; absent: none to go by. */
  percent?: number;
  for?: HeavyJobFor;
};

export type WaitingHeavyJob = {
  label: string;
  cwd: string;
  /** When it asked for a place. */
  queuedAt: string;
  /** The job whose place it should get (running, or waiting before it); absent: nothing before it. */
  behind?: string;
  /** About when it starts; absent: something before it has no earlier runs to go by. */
  startsAt?: string;
  for?: HeavyJobFor;
};

/**
 * Why heavy-run took a job for stuck: its heavy-run is gone but what it started still holds the place (`holder-gone`),
 * the job ended but what it started still holds the place (`left-behind`), or no progress for far longer than usual.
 */
export type StuckReason = 'holder-gone' | 'left-behind' | 'no-progress';
const STUCK_REASONS: readonly unknown[] = ['holder-gone', 'left-behind', 'no-progress'] satisfies StuckReason[];

/** A program holding a stuck job's place (or started by one), as heavy-run found it. */
export type StuckProcess = { pid: number; ppid: number; elapsed: string; command: string };

/** A job heavy-run found stuck (its stuck records). */
export type StuckHeavyJob = {
  /** heavy-run's run id: the same record found again has the same one. */
  run: string;
  label: string;
  cwd: string;
  reason: StuckReason;
  startedAt: string;
  /** When heavy-run found it stuck. */
  detectedAt: string;
  /** When it last showed progress; absent: unknown. */
  lastActivityAt?: string;
  /** When the job ended (its run-end), for `left-behind`; absent: not ended, or an older record. */
  endedAt?: string;
  /** How long it usually takes and the time without progress taken for stuck (seconds); absent: no earlier runs. */
  usualSeconds?: number;
  thresholdSeconds?: number;
  /** The pid heavy-run started it as, and whether that is still alive. */
  registeredPid: number;
  registeredAlive: boolean;
  /** The pids really holding the place. */
  holders: number[];
  /** The holders and what they started, at most STUCK_PROCESSES, commands cut short. */
  processes: StuckProcess[];
  /** The labels of the jobs that were waiting for a place when it was found. */
  waitingBehind: string[];
  /** When the place was free again; absent: it still holds it. */
  resolvedAt?: string;
  /** How: `ended`, its processes ended. */
  resolvedBy?: 'ended';
  for?: HeavyJobFor;
  /** The stuck record itself, with all heavy-run looked at (open files, where each process is). */
  evidence: string;
};

/** `unread`: heavy-run's records couldn't be read (none on this host, or not readable): the lists are empty for that, not because nothing runs. */
export type HeavyQueue = { running: HeavyJob[]; waiting: WaitingHeavyJob[]; stuck: StuckHeavyJob[]; unread?: true };

type RunState = {
  label: string; cwd: string; pid: number; startedAt: string; ended: boolean;
  project?: string; lane?: string; for?: HeavyJobFor; exit?: number; duration?: number;
};

function forOf(change: unknown): HeavyJobFor | undefined {
  if (!change || typeof change !== 'object') return undefined;
  const { worktree, ticket } = change as Record<string, unknown>;
  const found: HeavyJobFor = {
    ...(typeof worktree === 'string' && path.isAbsolute(worktree) ? { worktree } : {}),
    ...(typeof ticket === 'string' && ticket ? { ticket } : {}),
  };
  return Object.keys(found).length ? found : undefined;
}

/** What one record says (exported for its tests): its run's start and whether (and how) it ended; null when it has no start this reads. */
export function readRunRecord(text: string): RunState | null {
  let state: RunState | null = null;
  let end: { exit?: number; duration?: number } | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const { v, kind, label, cwd, pid, ts, project, lane, change, exit, duration } = row as Record<string, unknown>;
    if (v !== 1) continue;
    if (kind === 'run-end') {
      end = {
        ...(typeof exit === 'number' ? { exit } : {}),
        ...(typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? { duration } : {}),
      };
    }
    if (kind !== 'run-start' || state) continue;
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || typeof pid !== 'number' || typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    const jobFor = forOf(change);
    state = {
      label: typeof label === 'string' ? label : '', cwd, pid, startedAt: new Date(ts * 1000).toISOString(), ended: false,
      ...(typeof project === 'string' && project ? { project } : {}),
      ...(typeof lane === 'string' && lane ? { lane } : {}),
      ...(jobFor ? { for: jobFor } : {}),
    };
  }
  if (!state) return null;
  return end ? { ...state, ended: true, ...end } : state;
}

type Waiter = { pid: number; label: string; cwd: string; lane: string; queuedAt: number; for?: HeavyJobFor };

/** A waiting file's job (exported for its tests); null when it doesn't read as one. */
export function readWaiting(text: string): Waiter | null {
  let row: unknown;
  try {
    row = JSON.parse(text);
  } catch {
    return null;
  }
  if (!row || typeof row !== 'object') return null;
  const { pid, label, cwd, lane, asked, started, change } = row as Record<string, unknown>;
  const at = typeof asked === 'number' ? asked : started;
  if (typeof pid !== 'number' || typeof cwd !== 'string' || !path.isAbsolute(cwd) || typeof at !== 'number' || !Number.isFinite(at)) return null;
  const jobFor = forOf(change);
  return { pid, label: typeof label === 'string' ? label : '', cwd, lane: typeof lane === 'string' && lane ? lane : 'slow', queuedAt: at * 1000, ...(jobFor ? { for: jobFor } : {}) };
}

/** How many of a stuck job's processes are kept, and how long a command. */
export const STUCK_PROCESSES = 8;
const COMMAND_CHARS = 200;

const seconds = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const iso = (at: number) => new Date(at * 1000).toISOString();
const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** A stuck record (exported for its tests), with `evidence` its file; null when it doesn't read as one. */
export function readStuck(text: string, evidence: string): StuckHeavyJob | null {
  let row: unknown;
  try {
    row = JSON.parse(text);
  } catch {
    return null;
  }
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const {
    v, kind, run, label, cwd, reason, detected, started, last_activity: lastActivity, ended, usual, threshold,
    registered_pid: registeredPid, registered_alive: registeredAlive, holders, processes, waiting, resolved, resolved_by: resolvedBy, change,
  } = row as Record<string, unknown>;
  if (v !== 1 || kind !== 'stuck' || typeof run !== 'string' || !run || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  if (!STUCK_REASONS.includes(reason) || !seconds(detected) || !seconds(started) || typeof registeredPid !== 'number') return null;
  const pids = Array.isArray(holders) ? holders.filter((pid): pid is number => typeof pid === 'number') : [];
  const kept: StuckProcess[] = (Array.isArray(processes) ? processes : []).flatMap((one) => {
    if (!one || typeof one !== 'object') return [];
    const { pid, ppid, elapsed, command } = one as Record<string, unknown>;
    if (typeof pid !== 'number') return [];
    return [{ pid, ppid: typeof ppid === 'number' ? ppid : 0, elapsed: typeof elapsed === 'string' ? elapsed : '', command: cut(typeof command === 'string' ? command : '', COMMAND_CHARS) }];
  });
  // The holders first: they are what keeps the place.
  kept.sort((a, b) => Number(pids.includes(b.pid)) - Number(pids.includes(a.pid)));
  const behind = (Array.isArray(waiting) ? waiting : []).flatMap((one) => {
    const name = one && typeof one === 'object' ? (one as Record<string, unknown>).label : undefined;
    return typeof name === 'string' && name ? [name] : [];
  });
  const jobFor = forOf(change);
  return {
    run, label: typeof label === 'string' ? label : '', cwd, reason: reason as StuckReason, startedAt: iso(started), detectedAt: iso(detected),
    ...(seconds(lastActivity) ? { lastActivityAt: iso(lastActivity) } : {}),
    ...(seconds(ended) ? { endedAt: iso(ended) } : {}),
    ...(seconds(usual) ? { usualSeconds: usual } : {}),
    ...(seconds(threshold) ? { thresholdSeconds: threshold } : {}),
    registeredPid, registeredAlive: registeredAlive === true,
    holders: pids, processes: kept.slice(0, STUCK_PROCESSES), waitingBehind: [...new Set(behind)],
    ...(seconds(resolved) ? { resolvedAt: iso(resolved) } : {}),
    ...(resolvedBy === 'ended' ? { resolvedBy } : {}),
    ...(jobFor ? { for: jobFor } : {}),
    evidence,
  };
}

const RUN_ID_START = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/;

/** When a run id says its run started (ms), or null when it doesn't read as one. */
export function runIdStart(name: string): number | null {
  const match = RUN_ID_START.exec(name);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number) as number[];
  return Date.UTC(y!, mo! - 1, d!, h!, mi!, s!);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // There but not ours to signal: running all the same.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** heavy-run's state folder, as it finds it: HEAVY_RUN_STATE, else XDG_STATE_HOME's, else ~/.local/state's. */
export function heavyRunStateDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.HEAVY_RUN_STATE || path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'heavy-run');
}

/** heavy-run's HISTORY_RUNS: how many earlier runs its estimate goes by. */
const HISTORY_RUNS = 5;
const EDGE_BYTES = 16_384;

/** A record's first and last lines (its run-start, its run-end), without reading what a long run wrote in between. */
async function headAndTail(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size <= 2 * EDGE_BYTES) return (await handle.readFile()).toString('utf8');
    const head = Buffer.alloc(EDGE_BYTES);
    const tail = Buffer.alloc(EDGE_BYTES);
    await handle.read(head, 0, EDGE_BYTES, 0);
    await handle.read(tail, 0, EDGE_BYTES, size - EDGE_BYTES);
    // A line cut at either edge is skipped as a line cut short.
    return `${head.toString('utf8')}\n${tail.toString('utf8')}`;
  } finally {
    await handle.close();
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** A finished run, as the estimate needs it (exported for its tests). */
export type FinishedRun = { name: string; label: string; cwd: string; project?: string; exit?: number; duration: number };

/** How long a (project, label) usually takes (seconds), heavy-run's way; null: no earlier run to go by. */
export function usualSeconds(finished: readonly FinishedRun[], project: string | undefined, label: string): number | null {
  if (!project) return null;
  const earlier = finished.filter((run) => run.project === project && run.label === label)
    .sort((a, b) => b.name.localeCompare(a.name)).slice(0, HISTORY_RUNS);
  const ok = earlier.filter((run) => run.exit === 0);
  const durations = (ok.length ? ok : earlier).map((run) => run.duration);
  return durations.length ? median(durations) : null;
}

/**
 * Where each waiting job should start, heavy-run's way (heavy_run_lanes.expected_wait): in its
 * lane the running jobs' ends, then each waiter before it taking the first place that frees up.
 * `startsAt` (ms) null where something before it has no estimate; `behind`, whose place it gets.
 */
export function waitingStarts(
  running: readonly { lane: string; endsAt: number | null; label: string }[],
  waiting: readonly { lane: string; label: string; usual: number | null }[],
  now: number,
): { startsAt: number | null; behind: string | null }[] {
  const lanes = new Map<string, { at: number | null; label: string | null }[]>();
  for (const job of running) {
    const places = lanes.get(job.lane) ?? [];
    places.push({ at: job.endsAt === null ? null : Math.max(now, job.endsAt), label: job.label });
    lanes.set(job.lane, places);
  }
  return waiting.map((job) => {
    const places = lanes.get(job.lane) ?? [{ at: now, label: null }];
    lanes.set(job.lane, places);
    // The place freeing first; an unknown end is last, and leaves what comes after it unknown.
    places.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
    const first = places[0]!;
    const answer = { startsAt: first.at, behind: first.label };
    first.at = first.at === null || job.usual === null ? null : first.at + job.usual * 1000;
    first.label = job.label;
    return answer;
  });
}

export type HeavyJobsOptions = { dir?: string; now?: () => number; alive?: (pid: number) => boolean };

/** Reads the queue: the running jobs, each with its estimate, and the waiting ones, where each should start. */
export function heavyQueueReader(options: HeavyJobsOptions = {}): (withinHours: number) => Promise<HeavyQueue> {
  const state = options.dir ?? heavyRunStateDir();
  const runs = path.join(state, 'runs');
  const now = options.now ?? Date.now;
  const isAlive = options.alive ?? alive;
  // Finished records never change: read once (null: one without a duration).
  const finished = new Map<string, FinishedRun | null>();
  return async (withinHours) => {
    let names: string[];
    try {
      names = await readdir(runs);
    } catch {
      return { running: [], waiting: [], stuck: [], unread: true };
    }
    const at = now();
    const from = at - withinHours * 3_600_000;
    const present = new Set(names);
    for (const name of finished.keys()) if (!present.has(name)) finished.delete(name);
    const open: RunState[] = [];
    for (const name of names) {
      if (!name.endsWith('.jsonl') || finished.has(name)) continue;
      const start = runIdStart(name);
      if (start === null) continue;
      const record = readRunRecord(await headAndTail(path.join(runs, name)).catch(() => ''));
      if (!record) continue;
      if (record.ended) {
        finished.set(name, record.duration === undefined ? null : {
          name, label: record.label, cwd: record.cwd, duration: record.duration,
          ...(record.project ? { project: record.project } : {}), ...(record.exit !== undefined ? { exit: record.exit } : {}),
        });
        continue;
      }
      if (start >= from && isAlive(record.pid)) open.push(record);
    }
    const history = [...finished.values()].filter((one): one is FinishedRun => one !== null);
    const estimated = open.map((job) => {
      const usual = usualSeconds(history, job.project, job.label);
      return { job, usual, endsAt: usual === null ? null : Date.parse(job.startedAt) + usual * 1000 };
    });
    const running: HeavyJob[] = estimated.map(({ job, usual, endsAt }) => ({
      label: job.label, cwd: job.cwd, startedAt: job.startedAt,
      ...(endsAt !== null && usual ? {
        endsAt: new Date(Math.max(endsAt, at)).toISOString(),
        percent: Math.min(99, Math.max(0, Math.floor(((at - Date.parse(job.startedAt)) / (usual * 1000)) * 100))),
      } : {}),
      ...(job.for ? { for: job.for } : {}),
    }));

    let files: string[];
    try {
      files = (await readdir(state)).filter((name) => name.startsWith('waiting-') && name.endsWith('.json'));
    } catch {
      files = [];
    }
    const waiters: Waiter[] = [];
    for (const name of files) {
      const job = readWaiting(await readFile(path.join(state, name), 'utf8').catch(() => ''));
      if (job && isAlive(job.pid)) waiters.push(job);
    }
    // Longest waiting first, as heavy-run serves them.
    waiters.sort((a, b) => a.queuedAt - b.queuedAt || a.pid - b.pid);
    // A waiter's project (the file doesn't say it): its folder's earlier runs', else the repository it is in.
    const projectOf = (cwd: string): string | undefined =>
      [...history, ...open].find((run) => run.cwd === cwd && run.project)?.project
      ?? history.find((run) => run.project && (cwd === run.project || cwd.startsWith(`${run.project}/`)))?.project;
    const starts = waitingStarts(
      estimated.map(({ job, endsAt }) => ({ lane: job.lane ?? 'slow', endsAt, label: job.label })),
      waiters.map((job) => ({ lane: job.lane, label: job.label, usual: usualSeconds(history, projectOf(job.cwd), job.label) })),
      at,
    );
    const waiting: WaitingHeavyJob[] = waiters.map((job, index) => {
      const { startsAt, behind } = starts[index]!;
      return {
        label: job.label, cwd: job.cwd, queuedAt: new Date(job.queuedAt).toISOString(),
        ...(behind ? { behind } : {}),
        ...(startsAt !== null ? { startsAt: new Date(startsAt).toISOString() } : {}),
        ...(job.for ? { for: job.for } : {}),
      };
    });
    return { running, waiting, stuck: await readStuckRecords(path.join(state, 'stuck'), from) };
  };
}

/** The stuck records: the open ones, and those resolved since `from` (ms); the oldest found first. */
async function readStuckRecords(folder: string, from: number): Promise<StuckHeavyJob[]> {
  let names: string[];
  try {
    names = (await readdir(folder)).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  const found: StuckHeavyJob[] = [];
  for (const name of names) {
    const file = path.join(folder, name);
    const job = readStuck(await readFile(file, 'utf8').catch(() => ''), file);
    if (job && (!job.resolvedAt || Date.parse(job.resolvedAt) >= from)) found.push(job);
  }
  return found.sort((a, b) => a.detectedAt.localeCompare(b.detectedAt) || a.run.localeCompare(b.run));
}

/** The running jobs only (ModuleHost.jobs.running). */
export function heavyJobsReader(options: HeavyJobsOptions = {}): (withinHours: number) => Promise<HeavyJob[]> {
  const read = heavyQueueReader(options);
  return async (withinHours) => (await read(withinHours)).running;
}
