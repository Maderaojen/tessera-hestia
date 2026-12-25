import { UPKEEP_MEASURES, type UpkeepBudget, type UpkeepMeasure, type UpkeepQuietCheck, type UpkeepSample } from '../../contract/upkeep.js';
import { PACE_DOWN, PACE_UP, PACED_MEASURES, QUIET_TARGET } from './budget.js';

// Counts what happens between two samples and turns it into one: no timers,
// no process, so it is tested on its own (index.ts feeds it).

export type Readings = {
  /** Transcript text parsed so far, in bytes (providers/jsonl.ts). */
  transcriptBytesParsed: number;
  transcriptCacheBytes: number;
  rssBytes: number;
  heapBytes: number;
  eventLoopP99Ms: number;
};

const MB = 1024 * 1024;
const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

export class Sampler {
  private ticks = 0;
  private tickMsSum = 0;
  private tickMsMax = 0;
  private spawns = 0;
  private sessions = 0;
  // The most any pass of the window found (PollTickActivity).
  private busy = 0;
  private viewed = 0;
  private terminalViews = 0;
  private since: number;
  private parsedAtStart: number;

  constructor(now: number, transcriptBytesParsed: number) {
    this.since = now;
    this.parsedAtStart = transcriptBytesParsed;
  }

  tick(ms: number, sessions: number, activity?: { busy: number; viewed: number; terminalViews: number }): void {
    this.ticks += 1;
    this.tickMsSum += ms;
    this.tickMsMax = Math.max(this.tickMsMax, ms);
    this.sessions = sessions;
    if (activity) {
      this.busy = Math.max(this.busy, activity.busy);
      this.viewed = Math.max(this.viewed, activity.viewed);
      this.terminalViews = Math.max(this.terminalViews, activity.terminalViews);
    }
  }

  spawn(): void {
    this.spawns += 1;
  }

  /** The sample since the last one, and a fresh count from here. */
  take(now: number, readings: Readings, pace = 1): UpkeepSample {
    const seconds = Math.max(0.001, (now - this.since) / 1000);
    const perMinute = (count: number) => round((count * 60) / seconds);
    const sample: UpkeepSample = {
      at: new Date(now).toISOString(),
      windowSeconds: round(seconds),
      sessions: this.sessions,
      busySessions: this.busy,
      viewedSessions: this.viewed,
      terminalViews: this.terminalViews,
      ticks: this.ticks,
      tickMs: this.ticks ? round(this.tickMsSum / this.ticks) : 0,
      tickMsMax: round(this.tickMsMax),
      spawnsPerMinute: perMinute(this.spawns),
      rssMb: round(readings.rssBytes / MB),
      heapMb: round(readings.heapBytes / MB),
      eventLoopP99Ms: round(readings.eventLoopP99Ms),
      transcriptMbPerMinute: round(((readings.transcriptBytesParsed - this.parsedAtStart) / MB) * (60 / seconds), 2),
      transcriptCacheMb: round(readings.transcriptCacheBytes / MB),
      pace,
    };
    this.ticks = 0;
    this.tickMsSum = 0;
    this.tickMsMax = 0;
    this.spawns = 0;
    this.busy = 0;
    this.viewed = 0;
    this.terminalViews = 0;
    this.since = now;
    this.parsedAtStart = readings.transcriptBytesParsed;
    return sample;
  }
}

/** The measures a sample is over budget on. */
export function overBudget(sample: UpkeepSample | undefined, budget: UpkeepBudget): UpkeepMeasure[] {
  if (!sample) return [];
  return UPKEEP_MEASURES.filter((measure) => sample[measure] > budget[measure]);
}

/** The poller's next pace after a sample: slower while over budget on what it drives, back toward normal once within. */
export function nextPace(current: number, sample: UpkeepSample, budget: UpkeepBudget, max: number): number {
  const over = PACED_MEASURES.some((measure) => sample[measure] > budget[measure]);
  return over ? Math.min(max, current + PACE_UP) : Math.max(1, current - PACE_DOWN);
}

/**
 * The quiet host's target (QUIET_TARGET) against the latest samples: quiet
 * when each of the last `samples` had at most `busySessionsMax` sessions
 * going and no terminal view open; then their processes a minute on
 * average, over the target or not. A sample that doesn't say its
 * conditions isn't quiet.
 */
export function quietCheck(samples: readonly UpkeepSample[], target = QUIET_TARGET): UpkeepQuietCheck {
  const last = samples.slice(-target.samples);
  const quiet = last.length === target.samples && last.every((sample) => sample.busySessions !== undefined
    && sample.busySessions <= target.busySessionsMax && sample.terminalViews === 0);
  if (!quiet) return { ...target, quiet: false, spawnsPerMinute: null, over: false };
  const spawnsPerMinute = round(last.reduce((sum, sample) => sum + sample.spawnsPerMinute, 0) / last.length);
  return { ...target, quiet: true, spawnsPerMinute, over: spawnsPerMinute > target.spawnsPerMinuteMax };
}
